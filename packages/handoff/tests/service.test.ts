import { afterEach, describe, expect, it } from 'vitest';
import {
  createMemoryReplayGuard,
  verify,
  WEBHOOK_EVENT_TASK_FINISHED,
} from '@unisoul-ai/handoff-protocol';
import {
  HANDOFF_RUN_DEADLINE_MS,
  callHandoffTool,
  handoffToolDefinitions,
  startHandoffRunner,
} from '../src/index.js';
import { json, mockServer, routineAccepted, ROUTINE_TOKEN, setup, STORES } from './helpers.js';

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

describe.each(STORES)('handoff service on the $name store', ({ make }) => {
  it('dispatches, the runner reads and reports, and the result webhook arrives verified', async () => {
    let clock = new Date('2026-12-16T10:00:00Z');
    const routine = await server((_req, res) => routineAccepted(res));
    const receiver = await server((_req, res) => json(res, 200, {}));
    const { service, target, logs } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
      now: () => clock,
    });
    const { secret } = await service.setResultWebhook('orchestrator', `${receiver.origin}/results`);

    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      title: 'Fix the flaky test',
      instructions: 'Find and fix it. Open a PR.',
    });
    expect(sent).toMatchObject({ status: 'fired', fired: true, outcome: 'accepted' });
    expect(JSON.parse(routine.received[0]!.body)).toEqual({ text: sent.taskId });

    const read = await service.readTask(sent.taskId!, 'routine-runner');
    expect(read).toMatchObject({ status: 'running', instructions: 'Find and fix it. Open a PR.' });
    await expect(service.readTask(sent.taskId!, 'orchestrator')).rejects.toMatchObject({
      code: 'task_not_found',
    });

    clock = new Date(clock.getTime() + 60_000);
    await service.reportResult({
      taskId: sent.taskId!,
      runnerAgentConnectionId: 'routine-runner',
      status: 'succeeded',
      summary: 'Fixed a race in the setup.',
      prUrl: 'https://github.com/example/repo/pull/1',
    });
    await expect(
      service.reportResult({
        taskId: sent.taskId!,
        runnerAgentConnectionId: 'routine-runner',
        status: 'failed',
        summary: 'again',
      }),
    ).rejects.toMatchObject({ code: 'task_closed' });

    expect(await service.deliverResults()).toEqual({ delivered: 1, failed: 0, retrying: 0 });
    const [delivery] = receiver.received;
    const verified = await verify({
      secret,
      rawBody: delivery!.body,
      headers: delivery!.headers as Record<string, string>,
      now: clock,
      replayGuard: createMemoryReplayGuard(),
    });
    expect(verified).toMatchObject({
      ok: true,
      event: WEBHOOK_EVENT_TASK_FINISHED,
      payload: {
        task_id: sent.taskId,
        status: 'succeeded',
        summary: 'Fixed a race in the setup.',
        pr_url: 'https://github.com/example/repo/pull/1',
        target_agent_name: 'routine-runner',
      },
    });
    // The payload never carries the instructions, the fire URL or a secret.
    expect(delivery!.body).not.toContain('Find and fix it');
    expect(delivery!.body).not.toContain('claude_code/routines');
    expect(delivery!.body).not.toContain(ROUTINE_TOKEN);
    for (const line of logs) {
      expect(line).not.toContain(ROUTINE_TOKEN);
      expect(line).not.toContain(secret);
    }
    await service.store.close();
  });

  it('refuses without a grant and creates no task', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const { service, target, store } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
    });
    expect(
      await service.dispatch({
        callerAgentConnectionId: 'stranger',
        targetId: target.id,
        instructions: 'x',
      }),
    ).toEqual({ taskId: null, status: null, fired: false, reason: 'not_granted' });
    expect(
      await service.dispatch({
        callerAgentConnectionId: 'orchestrator',
        targetId: 'no-such-target',
      }),
    ).toMatchObject({ fired: false, reason: 'not_granted' });
    expect(await store.listTasks()).toEqual([]);
    expect(routine.received).toHaveLength(0);
    await store.close();
  });

  it('never fires a fire_unknown task again', async () => {
    const routine = await server(() => undefined);
    const { service, target, store } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
    });
    const first = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'x',
    });
    expect(first).toMatchObject({ status: 'fire_unknown', fired: true, outcome: 'fire_unknown' });
    const retry = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      taskId: first.taskId,
    });
    expect(retry).toEqual({ taskId: first.taskId, status: 'fire_unknown', fired: false });
    expect(routine.received).toHaveLength(1);
    expect((await store.listFireAttempts(first.taskId!)).map((a) => a.outcome)).toEqual([
      'fire_unknown',
    ]);
    await store.close();
  });

  it('retries an approved task refused before firing, then fires it once', async () => {
    const routine = await server((_req, res) => routineAccepted(res));
    const { service, target, store, secrets } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
    });
    await secrets.deleteTargetToken(target.id);
    const refused = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'x',
    });
    expect(refused).toMatchObject({ status: 'approved', fired: false, reason: 'no_token' });
    expect((await store.getTask(refused.taskId!))?.failureReason).toBe('no_token');
    await service.setTargetToken(target.id, ROUTINE_TOKEN);
    const fired = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      taskId: refused.taskId,
    });
    expect(fired).toMatchObject({ status: 'fired', fired: true });
    const again = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      taskId: refused.taskId,
    });
    expect(again).toEqual({ taskId: refused.taskId, status: 'fired', fired: false });
    expect(routine.received).toHaveLength(1);
    await store.close();
  });

  it('marks the target reauth_required on a 401 and refuses later fires', async () => {
    const routine = await server((_req, res) => json(res, 401, {}));
    const { service, target, store } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
    });
    const first = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
    });
    expect(first).toMatchObject({ status: 'failed', outcome: 'rejected_auth' });
    expect((await store.getTarget(target.id))?.credentialStatus).toBe('reauth_required');
    const second = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
    });
    expect(second).toMatchObject({ status: 'approved', fired: false, reason: 'reauth_required' });
    expect(routine.received).toHaveLength(1);
    await store.close();
  });

  it('times out a fired task after the run deadline and tells the waker', async () => {
    let clock = new Date('2026-12-16T10:00:00Z');
    const routine = await server((_req, res) => routineAccepted(res));
    const receiver = await server((_req, res) => json(res, 204, {}));
    const { service, target, store } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
      now: () => clock,
    });
    const { secret } = await service.setResultWebhook('orchestrator', `${receiver.origin}/r`);
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
    });
    clock = new Date(clock.getTime() + HANDOFF_RUN_DEADLINE_MS - 1);
    expect(await service.expireTasks()).toEqual([]);
    clock = new Date(clock.getTime() + 2);
    const runner = startHandoffRunner(service, { intervalMs: 60_000 });
    expect(await runner.tick()).toEqual({ expired: 1, delivered: 1, failed: 0, retrying: 0 });
    runner.stop();
    await expect(
      service.reportResult({
        taskId: sent.taskId!,
        runnerAgentConnectionId: 'routine-runner',
        status: 'succeeded',
        summary: 'late',
      }),
    ).rejects.toMatchObject({ code: 'task_closed', message: expect.stringContaining('timed out') });
    const verified = await verify({
      secret,
      rawBody: receiver.received[0]!.body,
      headers: receiver.received[0]!.headers as Record<string, string>,
      now: clock,
      replayGuard: false,
    });
    expect(verified).toMatchObject({ ok: true, payload: { status: 'timed_out' } });
    await store.close();
  });

  it('retries a result webhook on 5xx and stops on 4xx', async () => {
    let clock = new Date('2026-12-16T10:00:00Z');
    let status = 503;
    const routine = await server((_req, res) => routineAccepted(res));
    const receiver = await server((_req, res) => json(res, status, {}));
    const { service, target, store } = await setup({
      store: make(),
      fetchImpl: routine.routineFetch,
      now: () => clock,
    });
    await service.setResultWebhook('orchestrator', `${receiver.origin}/r`);
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
    });
    await service.reportResult({
      taskId: sent.taskId!,
      runnerAgentConnectionId: 'routine-runner',
      status: 'failed',
      summary: 'no',
    });
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 0, retrying: 1 });
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 0, retrying: 0 });
    clock = new Date(clock.getTime() + 10_001);
    status = 400;
    expect(await service.deliverResults()).toEqual({ delivered: 0, failed: 1, retrying: 0 });
    // The same delivery id across retries.
    const ids = receiver.received.map((r) => r.headers['x-unisoul-delivery']);
    expect(new Set(ids).size).toBe(1);
    await store.close();
  });

  it('wakes a signed-webhook runner with a secret it can verify', async () => {
    const runnerServer = await server((_req, res) => json(res, 202, {}));
    const { service, store } = await setup({ store: make() });
    const { target, secret } = await service.addTarget({
      agentConnectionId: 'local-runner',
      provider: 'signed_webhook',
      fireUrl: `${runnerServer.origin}/wake`,
    });
    expect(secret).toMatch(/^whsec_/);
    await service.grant(target.id, 'orchestrator');
    const sent = await service.dispatch({
      callerAgentConnectionId: 'orchestrator',
      targetId: target.id,
      instructions: 'x',
    });
    expect(sent).toMatchObject({ status: 'fired', fired: true });
    const verified = await verify({
      secret: secret!,
      rawBody: runnerServer.received[0]!.body,
      headers: runnerServer.received[0]!.headers as Record<string, string>,
      replayGuard: false,
    });
    expect(verified).toMatchObject({
      ok: true,
      payload: { task_id: sent.taskId, target_id: target.id },
    });
    await store.close();
  });
});

describe('handoff tools', () => {
  it('lists four tools with no hosted prefix', () => {
    expect(handoffToolDefinitions().map((tool) => tool.name)).toEqual([
      'dispatch_task',
      'get_dispatch_task',
      'read_task',
      'report_result',
    ]);
  });

  it('answers calls and turns handoff errors into tool errors', async () => {
    const routine = await mockServer((_req, res) => routineAccepted(res));
    servers.push(routine);
    const { service, target, store } = await setup({ fetchImpl: routine.routineFetch });
    const sent = await callHandoffTool(
      service,
      'dispatch_task',
      { target_id: target.id, title: 'T', instructions: 'I' },
      { agent: 'orchestrator' },
    );
    expect(sent).toMatchObject({ ok: true, payload: { status: 'fired', fired: true } });
    const taskId = (sent as unknown as { payload: { task_id: string } }).payload.task_id;
    const view = await callHandoffTool(
      service,
      'get_dispatch_task',
      { task_id: taskId },
      { agent: 'orchestrator' },
    );
    expect(view).toMatchObject({
      ok: true,
      payload: { task_id: taskId, status: 'fired', title: 'T' },
    });
    expect((view as unknown as { payload: Record<string, unknown> }).payload).not.toHaveProperty(
      'instructions',
    );
    expect(
      await callHandoffTool(service, 'read_task', { task_id: taskId }, { agent: 'routine-runner' }),
    ).toMatchObject({
      ok: true,
      payload: { instructions: 'I', status: 'running' },
    });
    expect(
      await callHandoffTool(
        service,
        'report_result',
        { task_id: taskId, status: 'succeeded', summary: 'ok', pr_url: 'http://x' },
        { agent: 'routine-runner' },
      ),
    ).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(
      await callHandoffTool(
        service,
        'get_dispatch_task',
        { task_id: taskId },
        { agent: 'stranger' },
      ),
    ).toMatchObject({ ok: false, error: { code: 'task_not_found' } });
    await store.close();
  });
});
