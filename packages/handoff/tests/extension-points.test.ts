/**
 * The optional hooks a hosted service plugs into: URL policy, fire caps,
 * dispatch events, user actors, Agent profiles, provider events and saving a
 * webhook with its secret. Each is off by default, so local behaviour is the
 * same as without them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryReplayGuard, verify } from '@unisoul-ai/handoff-protocol';
import {
  HandoffService,
  InMemoryHandoffStore,
  InMemorySecretStore,
  callHandoffTool,
  matchesProviderSession,
  normalizeProviderSessionId,
  providerSessionIdVariants,
  type HandoffDeliveryEvent,
  type HandoffEvent,
  type HandoffStore,
  type SecretStore,
} from '../src/index.js';
import {
  json,
  mockServer,
  overrideStore,
  routineAccepted,
  ROUTINE_TOKEN,
  ROUTINE_URL,
  setup,
  STORES,
} from './helpers.js';

let servers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
  servers = [];
});
async function server(handler: Parameters<typeof mockServer>[0]) {
  const s = await mockServer(handler);
  servers.push(s);
  return s;
}

const LONG_SECRET = 'whsec_given_secret_of_enough_length_0123456789';

describe('URL policy', () => {
  it('refuses a fire URL at add time and adds nothing', async () => {
    const store = new InMemoryHandoffStore();
    const { service } = await setup({ store });
    const strict = new HandoffService({
      store,
      secrets: service.secrets,
      urlPolicy: {
        fireUrl: () => ({ ok: false, problem: 'blocked_address', message: 'Not from here.' }),
      },
    });
    const before = (await store.listTargets()).length;
    await expect(
      strict.addTarget({
        agentConnectionId: 'other-runner',
        provider: 'claude_code_routine',
        fireUrl: ROUTINE_URL,
        token: 'tok',
      }),
    ).rejects.toMatchObject({
      code: 'fire_url_not_allowed',
      message: 'Not from here.',
      details: { problem: 'blocked_address' },
    });
    expect(await store.listTargets()).toHaveLength(before);
  });

  it('cannot loosen the built-in rules', async () => {
    const { service } = await setup({ extra: { urlPolicy: { webhookUrl: () => true } } });
    await expect(
      service.setResultWebhook('orchestrator', 'http://example.com/hook'),
    ).rejects.toMatchObject({ code: 'webhook_url_not_allowed' });
  });

  it('refuses a webhook URL, and a policy that throws refuses too', async () => {
    const { service } = await setup({
      extra: {
        urlPolicy: {
          webhookUrl: (url) => {
            if (url.includes('throw')) throw new Error('dns down');
            return { ok: false, problem: 'blocked_address', message: 'Use a public address.' };
          },
        },
      },
    });
    await expect(
      service.setResultWebhook('orchestrator', 'https://hooks.example.com/x'),
    ).rejects.toMatchObject({
      code: 'webhook_url_not_allowed',
      message: 'Use a public address.',
      details: { problem: 'blocked_address' },
    });
    await expect(
      service.setResultWebhook('orchestrator', 'https://throw.example.com/x'),
    ).rejects.toMatchObject({
      code: 'webhook_url_not_allowed',
      details: { problem: 'policy_error' },
    });
  });

  it('checks the fire URL again before every fire and refuses before the claim', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    let allow = true;
    const { service, store, target } = await setup({
      fetchImpl: routine.routineFetch,
      extra: { urlPolicy: { fireUrl: () => allow } },
    });
    allow = false;
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Do it',
    });
    expect(sent).toMatchObject({
      status: 'approved',
      fired: false,
      reason: 'fire_url_not_allowed',
    });
    expect(routine.received).toHaveLength(0);
    expect(await store.listFireAttempts(sent.taskId!)).toEqual([]);
    expect((await store.getTask(sent.taskId!))?.failureReason).toBe('fire_url_not_allowed');

    // Once the policy allows it again, the same task fires.
    allow = true;
    const retry = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      taskId: sent.taskId,
    });
    expect(retry).toMatchObject({ taskId: sent.taskId, status: 'fired', fired: true });
    expect(routine.received).toHaveLength(1);
  });

  it('checks the webhook URL again before every delivery', async () => {
    const receiver = await server((_req, res) => json(res, 200, {}));
    let allow = true;
    const { service } = await setup({
      extra: { urlPolicy: { webhookUrl: () => allow } },
    });
    // http://127.0.0.1 passes the built-in local rule; the policy decides.
    await service.setResultWebhook('orchestrator', `${receiver.origin}/results`);
    await service.store.enqueueTestDelivery('orchestrator');
    allow = false;
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 1, retrying: 0 });
    expect(receiver.received).toHaveLength(0);
    const [delivery] = await service.store.listDeliveries();
    expect(delivery).toMatchObject({ status: 'failed', lastError: 'url_not_allowed' });
  });

  it('retries a delivery when the policy could not check the URL just now', async () => {
    const receiver = await server((_req, res) => json(res, 200, {}));
    let verdict: { ok: boolean; problem?: string; retryable?: boolean } = { ok: true };
    const { service } = await setup({
      extra: { urlPolicy: { webhookUrl: () => verdict } },
    });
    await service.setResultWebhook('orchestrator', `${receiver.origin}/results`);
    await service.store.enqueueTestDelivery('orchestrator');
    verdict = { ok: false, problem: 'unresolved', retryable: true };
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 0, retrying: 1 });
    expect(receiver.received).toHaveLength(0);
    const [delivery] = await service.store.listDeliveries();
    expect(delivery).toMatchObject({ status: 'pending', lastError: 'network_error' });
  });

  it('does not let a retryable verdict save a URL', async () => {
    const { service } = await setup({
      extra: {
        urlPolicy: { webhookUrl: () => ({ ok: false, problem: 'unresolved', retryable: true }) },
      },
    });
    await expect(
      service.setResultWebhook('orchestrator', 'https://hooks.example.com/x'),
    ).rejects.toMatchObject({
      code: 'webhook_url_not_allowed',
      details: { problem: 'unresolved' },
    });
  });

  it('refuses a target and a fire on a retryable verdict', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    let retryable = false;
    const { service, target } = await setup({
      fetchImpl: routine.routineFetch,
      extra: {
        urlPolicy: {
          fireUrl: () => (retryable ? { ok: false, problem: 'unresolved', retryable: true } : true),
        },
      },
    });
    retryable = true;
    await expect(
      service.addTarget({
        agentConnectionId: 'other-runner',
        provider: 'claude_code_routine',
        fireUrl: ROUTINE_URL,
        token: ROUTINE_TOKEN,
      }),
    ).rejects.toMatchObject({ code: 'fire_url_not_allowed', details: { problem: 'unresolved' } });
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Do it',
    });
    expect(sent).toMatchObject({
      status: 'approved',
      fired: false,
      reason: 'fire_url_not_allowed',
    });
    expect(routine.received).toHaveLength(0);
  });

  it('keeps a routed URL that fails the built-in rules permanent, whatever the policy says', async () => {
    const inner = new InMemoryHandoffStore();
    const store = overrideStore(inner, {
      resolveDelivery: () =>
        Promise.resolve({ url: 'http://example.com/plain-http', profile: null }),
    });
    const { service } = await setup({
      store,
      extra: { urlPolicy: { webhookUrl: () => ({ ok: false, retryable: true }) } },
    });
    await inner.putResultWebhook({
      agentConnectionId: 'orchestrator',
      url: 'https://hooks.example.com/x',
    });
    await inner.enqueueTestDelivery('orchestrator');
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 1, retrying: 0 });
    expect((await inner.listDeliveries())[0]).toMatchObject({ lastError: 'url_not_allowed' });
  });
});

describe('delivery events', () => {
  it('moves on from a slow hook after a second', async () => {
    const receiver = await server((_req, res) => json(res, 200, {}));
    const lines: string[] = [];
    const { service } = await setup({
      extra: {
        onDeliveryAttempt: () => new Promise<void>(() => undefined),
        log: (line: string) => void lines.push(line),
      },
    });
    await service.setResultWebhook('orchestrator', `${receiver.origin}/results`);
    await service.store.enqueueTestDelivery('orchestrator');
    const started = Date.now();
    expect(await service.deliverResults()).toEqual({ delivered: 1, failed: 0, retrying: 0 });
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(
      lines.some((line) => line.startsWith('handoff.event_slow type=delivery_attempted')),
    ).toBe(true);
  });

  it('reports each delivery attempt with ids and outcome classes only', async () => {
    let status = 503;
    const receiver = await server((_req, res) => json(res, status, {}));
    const events: HandoffDeliveryEvent[] = [];
    let now = new Date('2026-12-18T09:00:00Z');
    const { service } = await setup({
      extra: { onDeliveryAttempt: (event) => void events.push(event), now: () => now },
    });
    await service.setResultWebhook('orchestrator', `${receiver.origin}/results`);
    const queued = await service.store.enqueueTestDelivery('orchestrator', now);
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 0, retrying: 1 });
    status = 200;
    now = new Date('2026-12-18T10:00:00Z');
    expect(await service.deliverResults()).toEqual({ delivered: 1, failed: 0, retrying: 0 });

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: 'delivery_attempted',
      deliveryId: queued!.id,
      agentConnectionId: queued!.agentConnectionId,
      agentProfileId: null,
      taskId: null,
      event: 'dispatch_result_webhook.test',
      httpStatus: 503,
      outcome: 'http_5xx',
      status: 'pending',
    });
    expect(events[1]).toMatchObject({ httpStatus: 200, outcome: 'delivered', status: 'delivered' });
    expect(JSON.stringify(events)).not.toContain(receiver.origin);
  });

  it('ignores an error from the delivery hook', async () => {
    const receiver = await server((_req, res) => json(res, 200, {}));
    const lines: string[] = [];
    const { service } = await setup({
      extra: {
        onDeliveryAttempt: () => {
          throw new Error('log sink down');
        },
        log: (line: string) => void lines.push(line),
      },
    });
    await service.setResultWebhook('orchestrator', `${receiver.origin}/results`);
    await service.store.enqueueTestDelivery('orchestrator');
    expect(await service.deliverResults()).toEqual({ delivered: 1, failed: 0, retrying: 0 });
    expect(
      lines.some((line) => line.startsWith('handoff.event_failed type=delivery_attempted')),
    ).toBe(true);
  });
});

describe('fire caps from the store', () => {
  it('passes a rate-limited claim through, keeps the task approved and sends nothing', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const events: HandoffEvent[] = [];
    const inner = new InMemoryHandoffStore();
    let capped = true;
    const store = overrideStore(inner, {
      claimTask: (input) =>
        capped
          ? Promise.resolve({ ok: false, reason: 'rate_limited_target', retryAfterMs: 41_999.2 })
          : inner.claimTask(input),
    });
    const { service, target } = await setup({
      store,
      fetchImpl: routine.routineFetch,
      extra: { onEvent: (event) => void events.push(event) },
    });
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Do it',
      requestId: 'req-1',
    });
    expect(sent).toMatchObject({
      status: 'approved',
      fired: false,
      reason: 'rate_limited_target',
      retryAfterMs: 42_000,
    });
    expect(routine.received).toHaveLength(0);
    expect((await inner.getTask(sent.taskId!))?.failureReason).toBe('rate_limited_target');
    expect(events).toEqual([
      {
        type: 'dispatch_refused',
        requestId: 'req-1',
        workspaceId: target.workspaceId,
        callerAgentConnectionId: 'orchestrator',
        targetId: target.id,
        taskId: sent.taskId,
        granted: true,
        reason: 'rate_limited_target',
        retryAfterMs: 42_000,
      },
    ]);

    const tool = await callHandoffTool(
      service,
      'dispatch_task',
      { target_id: target.id, instructions: 'Again' },
      { agent: 'orchestrator' },
    );
    expect(tool).toMatchObject({
      ok: true,
      payload: { reason: 'rate_limited_target', retry_after_ms: 42_000 },
    });

    // After the wait, the same task fires once.
    capped = false;
    const retry = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      taskId: sent.taskId,
    });
    expect(retry).toMatchObject({ taskId: sent.taskId, status: 'fired', fired: true });
    expect(routine.received).toHaveLength(1);
  });

  it('turns a delay that is not a number into zero', async () => {
    const inner = new InMemoryHandoffStore();
    const store = overrideStore(inner, {
      claimTask: () =>
        Promise.resolve({ ok: false, reason: 'rate_limited_workspace', retryAfterMs: Number.NaN }),
    });
    const { service, target } = await setup({ store });
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Do it',
    });
    expect(sent).toMatchObject({ reason: 'rate_limited_workspace', retryAfterMs: 0 });
  });
});

describe('dispatch events', () => {
  it('reports refusals and fires with ids and outcome classes only', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const events: HandoffEvent[] = [];
    const { service, target } = await setup({
      fetchImpl: routine.routineFetch,
      extra: { onEvent: (event) => void events.push(event) },
    });

    await service.dispatch({ callerAgentConnectionId: 'stranger', targetId: target.id });
    await service.dispatch({ callerAgentConnectionId: 'orchestrator', targetId: 'no-such-target' });
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      title: 'Secret title',
      instructions: 'Secret instructions',
    });

    expect(events).toEqual([
      {
        type: 'dispatch_refused',
        requestId: null,
        workspaceId: target.workspaceId,
        callerAgentConnectionId: 'stranger',
        targetId: target.id,
        taskId: null,
        granted: false,
        reason: 'not_granted',
      },
      // Nothing for the unknown target: there is nothing to attribute it to.
      {
        type: 'dispatch_attempted',
        requestId: null,
        workspaceId: target.workspaceId,
        callerAgentConnectionId: 'orchestrator',
        targetId: target.id,
        taskId: sent.taskId,
        granted: true,
        outcome: 'accepted',
        fired: true,
        httpStatus: 200,
      },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Secret|routine-token|trig_/);
  });

  it('ignores an event handler that throws', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const { service, target, logs } = await setup({
      fetchImpl: routine.routineFetch,
      extra: {
        onEvent: () => {
          throw new Error('audit down');
        },
      },
    });
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Do it',
    });
    expect(sent).toMatchObject({ status: 'fired', fired: true });
    expect(logs.some((line) => line.startsWith('handoff.event_failed'))).toBe(true);
  });
});

describe('a missing token', () => {
  it('refuses before the claim: the task stays approved and no fire attempt is recorded', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const { service, store, secrets, target } = await setup({ fetchImpl: routine.routineFetch });
    await secrets.deleteTargetToken(target.id);
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Do it',
    });
    expect(sent).toMatchObject({ status: 'approved', fired: false, reason: 'no_token' });
    expect(await store.listFireAttempts(sent.taskId!)).toEqual([]);
    expect(routine.received).toHaveLength(0);
  });
});

describe('user actors and Agent profiles', () => {
  it('passes them to the store and leaves them out locally', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const seen: Record<string, unknown>[] = [];
    const inner = new InMemoryHandoffStore();
    const store: HandoffStore = overrideStore(inner, {
      createTarget: (input) => (seen.push({ createTarget: input }), inner.createTarget(input)),
      grant: (input) => (seen.push({ grant: input }), inner.grant(input)),
      createTask: (input) => (seen.push({ createTask: input }), inner.createTask(input)),
      approveTask: (id, now, approvedByUserId) => (
        seen.push({ approveTask: { id, approvedByUserId } }),
        inner.approveTask(id, now, approvedByUserId)
      ),
    });
    const { service } = await setup({ store, fetchImpl: routine.routineFetch });
    const { target } = await service.addTarget({
      agentConnectionId: 'runner-2',
      provider: 'claude_code_routine',
      fireUrl: ROUTINE_URL,
      token: 'tok',
      createdByUserId: 'user-1',
    });
    await service.grant(target.id, 'waker', { grantedByUserId: 'user-2' });
    const sent = await service.dispatch({
      callerAgentConnectionId: 'waker',
      targetId: target.id,
      instructions: 'Do it',
      agentProfileId: 'profile-1',
      createdByUserId: 'user-3',
    });
    expect(seen).toContainEqual({
      createTarget: expect.objectContaining({ createdByUserId: 'user-1' }),
    });
    expect(seen).toContainEqual({
      grant: { targetId: target.id, granteeAgentConnectionId: 'waker', grantedByUserId: 'user-2' },
    });
    expect(seen).toContainEqual({
      createTask: expect.objectContaining({
        agentProfileId: 'profile-1',
        createdByUserId: 'user-3',
      }),
    });
    // The local store keeps none of them.
    expect(await inner.getTask(sent.taskId!)).not.toHaveProperty('agentProfileId');

    const draft = (await inner.createTask({
      dispatchTargetId: target.id,
      createdByAgentConnectionId: 'waker',
      instructions: 'Later',
    }))!;
    expect(await service.approve(draft.id, { approvedByUserId: 'user-4' })).toMatchObject({
      status: 'approved',
    });
    expect(seen).toContainEqual({ approveTask: { id: draft.id, approvedByUserId: 'user-4' } });
    expect(await service.approve(draft.id)).toBeUndefined();
  });

  it('routes a delivery through the store and signs it with the delivery secret', async () => {
    const receiver = await server((_req, res) => json(res, 200, {}));
    const profileSecret = 'whsec_profile_secret_0123456789abcdef0123';
    const secrets: SecretStore = Object.assign(new InMemorySecretStore(), {
      getDeliverySecret: () => Promise.resolve(profileSecret),
    });
    const inner = new InMemoryHandoffStore();
    const store = overrideStore(inner, {
      resolveDelivery: () =>
        Promise.resolve({
          url: `${receiver.origin}/profile-hook`,
          profile: { slug: 'nightly', name: 'Nightly bot' },
        }),
    });
    const { service } = await setup({ store, secrets });
    await service.setResultWebhook('orchestrator', `${receiver.origin}/default-hook`);
    await inner.enqueueTestDelivery('orchestrator');
    expect(await service.deliverResults()).toMatchObject({ delivered: 1 });

    const request = receiver.received[0]!;
    expect(request.url).toBe('/profile-hook');
    expect(JSON.parse(request.body)).toMatchObject({
      event: 'dispatch_result_webhook.test',
      profile_slug: 'nightly',
      profile_name: 'Nightly bot',
    });
    const verified = await verify({
      secret: profileSecret,
      rawBody: request.body,
      headers: request.headers as Record<string, string>,
      replayGuard: createMemoryReplayGuard(),
    });
    expect(verified.ok).toBe(true);
  });

  it('sends nothing when the store has nowhere to route a delivery', async () => {
    const inner = new InMemoryHandoffStore();
    const store = overrideStore(inner, {
      resolveDelivery: () => Promise.resolve({ url: null, profile: null }),
    });
    const { service } = await setup({ store });
    await service.setResultWebhook('orchestrator', 'https://hooks.example.com/x');
    await inner.enqueueTestDelivery('orchestrator');
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 1, retrying: 0 });
    expect((await inner.listDeliveries())[0]).toMatchObject({ lastError: 'webhook_removed' });
  });
});

describe('result webhook secrets', () => {
  it('takes a given secret of at least 32 characters and refuses a shorter one', async () => {
    const receiver = await server((_req, res) => json(res, 200, {}));
    const { service } = await setup();
    await expect(
      service.setResultWebhook('orchestrator', `${receiver.origin}/r`, {
        secret: 'short-secret-16ch',
      }),
    ).rejects.toMatchObject({ code: 'invalid_params', details: { field: 'secret' } });

    const { secret } = await service.setResultWebhook('orchestrator', `${receiver.origin}/r`, {
      secret: LONG_SECRET,
    });
    expect(secret).toBe(LONG_SECRET);
    await service.store.enqueueTestDelivery('orchestrator');
    await service.deliverResults();
    const request = receiver.received[0]!;
    const verified = await verify({
      secret: LONG_SECRET,
      rawBody: request.body,
      headers: request.headers as Record<string, string>,
      replayGuard: createMemoryReplayGuard(),
    });
    expect(verified.ok).toBe(true);
  });

  it('saves the URL and secret in one store call when the store keeps the secret', async () => {
    const saved: unknown[] = [];
    const inner = new InMemoryHandoffStore();
    const store = overrideStore(inner, {
      saveResultWebhook: (input) => {
        saved.push(input);
        return inner.putResultWebhook(input);
      },
    });
    const { service, secrets } = await setup({ store });
    const { secret } = await service.setResultWebhook(
      'orchestrator',
      'https://hooks.example.com/x',
      {
        changedBy: 'agent',
        createdByUserId: 'user-1',
      },
    );
    expect(saved).toEqual([
      expect.objectContaining({
        agentConnectionId: 'orchestrator',
        url: 'https://hooks.example.com/x',
        secret,
        changedBy: 'agent',
        createdByUserId: 'user-1',
      }),
    ]);
    expect(await secrets.getWebhookSecret('orchestrator')).toBeUndefined();
  });
});

describe('provider session ids', () => {
  it('normalises and lists every stored form', () => {
    expect(normalizeProviderSessionId('cse_abc')).toBe('abc');
    expect(normalizeProviderSessionId('session_abc')).toBe('abc');
    expect(normalizeProviderSessionId('abc')).toBe('abc');
    expect(normalizeProviderSessionId('cse_')).toBeNull();
    expect(normalizeProviderSessionId('a/b')).toBeNull();
    expect(providerSessionIdVariants('cse_abc')).toEqual(['cse_abc', 'session_abc']);
    expect(providerSessionIdVariants('abc')).toEqual(['abc', 'cse_abc', 'session_abc']);
    expect(providerSessionIdVariants('')).toEqual([]);
    const variants = providerSessionIdVariants('cse_abc');
    expect(
      matchesProviderSession(
        { providerSessionId: 'session_abc', providerSessionUrl: null },
        variants,
      ),
    ).toBe(true);
    expect(
      matchesProviderSession(
        { providerSessionId: null, providerSessionUrl: 'https://claude.ai/code/session_abc' },
        variants,
      ),
    ).toBe(true);
    expect(
      matchesProviderSession(
        { providerSessionId: 'session_abcd', providerSessionUrl: null },
        variants,
      ),
    ).toBe(false);
  });
});

describe.each(STORES)('provider events on the $name store', ({ make }) => {
  it('fails the live task of a session once and queues its result webhook', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const { service, store, target } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
    });
    await service.setResultWebhook('orchestrator', 'https://hooks.example.com/x');
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Do it',
    });
    // The fire answered session_01; the hook names the same session as cse_01.
    const failed = await service.failFromProviderEvent({
      providerSessionId: 'cse_01',
      failureReason: 'provider_usage_exhausted',
      summary: 'Claude ran out of usage before this task finished.',
    });
    expect(failed).toMatchObject({
      id: sent.taskId,
      status: 'failed',
      failureReason: 'provider_usage_exhausted',
      result: { summary: 'Claude ran out of usage before this task finished.' },
    });
    expect(await store.listDeliveries({ dispatchTaskId: sent.taskId! })).toHaveLength(1);

    // A replay, an unknown session and a bad id change nothing.
    expect(
      await service.failFromProviderEvent({
        providerSessionId: 'cse_01',
        failureReason: 'provider_error',
        summary: 'x',
      }),
    ).toBeUndefined();
    expect(
      await service.failFromProviderEvent({
        providerSessionId: 'cse_02',
        failureReason: 'provider_error',
        summary: 'x',
      }),
    ).toBeUndefined();
    expect(
      await service.failFromProviderEvent({
        providerSessionId: 'not a session',
        failureReason: 'provider_error',
        summary: 'x',
      }),
    ).toBeUndefined();
    expect(await store.listDeliveries({ dispatchTaskId: sent.taskId! })).toHaveLength(1);
    expect((await store.getTask(sent.taskId!))?.failureReason).toBe('provider_usage_exhausted');
  });

  it('fails a running task, but not one that already reported', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const { service, store, target } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
    });
    const first = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'One',
    });
    await service.readTask(first.taskId!, 'routine-runner'); // fired -> running
    await service.reportResult({
      taskId: first.taskId!,
      runnerAgentConnectionId: 'routine-runner',
      status: 'succeeded',
      summary: 'Done.',
    });
    // Same session id as the finished task: the finished one is not live.
    expect(
      await service.failFromProviderEvent({
        providerSessionId: 'session_01',
        failureReason: 'provider_error',
        summary: 'x',
      }),
    ).toBeUndefined();
    expect((await store.getTask(first.taskId!))?.status).toBe('succeeded');

    const second = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'Two',
    });
    await service.readTask(second.taskId!, 'routine-runner');
    const failed = await service.failFromProviderEvent({
      providerSessionId: 'session_01',
      failureReason: 'provider_error',
      summary: 'Stopped.',
    });
    expect(failed).toMatchObject({ id: second.taskId, status: 'failed' });
    expect((await store.getTask(first.taskId!))?.status).toBe('succeeded');
  });
});

it('reports undefined for a store without provider events', async () => {
  const inner = new InMemoryHandoffStore();
  const { service } = await setup({
    store: overrideStore(inner, { failTaskFromProviderEvent: undefined }),
  });
  expect(
    await service.failFromProviderEvent({
      providerSessionId: 'cse_01',
      failureReason: 'provider_error',
      summary: 'x',
    }),
  ).toBeUndefined();
});
