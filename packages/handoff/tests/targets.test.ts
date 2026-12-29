import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { verify } from '@unisoul-ai/handoff-protocol';
import {
  HANDOFF_SQLITE_SCHEMA_VERSION,
  type HandoffService,
  InMemoryHandoffStore,
  SqliteHandoffStore,
  callHandoffTool,
  handoffToolDefinitions,
  type HandoffEvent,
  type HandoffStore,
} from '../src/index.js';
import { json, mockServer, overrideStore, setup, STORES, tempDir } from './helpers.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** A service whose webhook targets all wake one local server. */
async function world(store: HandoffStore) {
  const server = await mockServer((_req, res) => json(res, 202, {}));
  const events: HandoffEvent[] = [];
  const base = await setup({ store, extra: { onEvent: (event) => void events.push(event) } });
  closers.push(
    () => server.close(),
    () => store.close(),
  );
  const add = async (
    agent: string,
    grantees: string[],
    extra: Partial<Parameters<HandoffService['addTarget']>[0]> = {},
  ) => {
    const { target, secret } = await base.service.addTarget({
      agentConnectionId: agent,
      provider: 'signed_webhook',
      fireUrl: `${server.origin}/private-wake-path`,
      ...extra,
    });
    for (const grantee of grantees) await base.service.grant(target.id, grantee);
    return { target, secret: secret! };
  };
  return { ...base, server, events, add };
}

describe.each(STORES)('target resolution on the $name store', ({ make }) => {
  it('resolves by id, slug and name, ignoring case and outer spaces', async () => {
    const { service, add } = await world(make());
    const { target } = await add('cody-agent', ['claude'], { name: 'Cody Bot', slug: 'cody' });
    for (const ref of [target.id, ` ${target.id} `, 'cody', ' CODY ', 'cody bot', 'Cody Bot']) {
      const found = await service.resolveTargetForCaller('claude', ref);
      expect(found, ref).toMatchObject({ ok: true, target: { id: target.id, slug: 'cody' } });
    }
  });

  it('prefers an id, then a slug, then a name', async () => {
    const { service, add } = await world(make());
    const { target: first } = await add('a1', ['claude'], { slug: 'helper', name: 'One' });
    const { target: second } = await add('a2', ['claude'], { slug: 'other', name: 'Helper' });
    expect(await service.resolveTargetForCaller('claude', 'helper')).toMatchObject({
      target: { id: first.id },
    });
    await add('a3', ['claude'], { slug: second.id, name: second.id });
    expect(await service.resolveTargetForCaller('claude', second.id)).toMatchObject({
      target: { id: second.id },
    });
  });

  it('returns safe choices when several match, and creates no task', async () => {
    const { service, store, server, add } = await world(make());
    const one = await add('c1', ['claude'], { name: 'Cody', slug: 'cody-1', profileSlug: 'p1' });
    const two = await add('c2', ['claude'], { name: 'cody' });
    await add('c3', [], { name: 'Cody' }); // Not granted, so never listed.
    const refused = await service.dispatch({ callerAgentConnectionId: 'claude', target: 'CODY' });
    expect(refused).toMatchObject({ taskId: null, fired: false, reason: 'ambiguous_target' });
    expect(refused.choices).toHaveLength(2);
    expect(refused.choices).toEqual(
      expect.arrayContaining([
        {
          target_id: one.target.id,
          name: 'Cody',
          slug: 'cody-1',
          provider: 'signed_webhook',
          profile_slug: 'p1',
        },
        { target_id: two.target.id, name: 'cody', slug: null, provider: 'signed_webhook' },
      ]),
    );
    const tool = await callHandoffTool(
      service,
      'dispatch_task',
      { target: 'cody' },
      { agent: 'claude' },
    );
    expect(tool).toMatchObject({ ok: true, payload: { reason: 'ambiguous_target' } });
    for (const text of [JSON.stringify(refused), JSON.stringify(tool)]) {
      expect(text).toContain(two.target.id);
      expect(text).not.toContain('private-wake-path');
      expect(text).not.toContain(one.secret);
      expect(text).not.toContain(two.secret);
    }
    expect(await store.listTasks()).toEqual([]);
    expect(server.received).toHaveLength(0);
  });

  it('answers the same for an ungranted target and an unknown one', async () => {
    const { service, events, add } = await world(make());
    const { target } = await add('cody-agent', ['claude'], { name: 'Cody', slug: 'cody' });
    for (const ref of [target.id, 'cody', 'Cody', 'nobody', '  ']) {
      expect(await service.resolveTargetForCaller('stranger', ref)).toEqual({
        ok: false,
        reason: 'not_granted',
      });
    }
    const dispatch = (ref: string) =>
      service.dispatch({ callerAgentConnectionId: 'stranger', target: ref });
    expect(await dispatch('cody')).toEqual(await dispatch('nobody'));
    expect(events).toEqual([]);
    expect(await service.listTargetsForCaller('stranger')).toEqual([]);
  });

  it('lists only granted targets, without URLs, and stops after a revoke', async () => {
    const { service, add } = await world(make());
    const { target } = await add('cody-agent', ['claude'], { name: 'Cody', slug: 'cody' });
    await add('other', []);
    const summary = {
      target_id: target.id,
      name: 'Cody',
      slug: 'cody',
      provider: 'signed_webhook',
    };
    expect(await service.listTargetsForCaller('claude')).toEqual([summary]);
    await service.revoke(target.id, 'claude');
    expect(await service.listTargetsForCaller('claude')).toEqual([]);
  });

  it('dispatches by name or by target_id through the tool', async () => {
    const { service, server, add } = await world(make());
    const { target } = await add('cody-agent', ['claude'], { name: 'Cody' });
    const call = (args: Record<string, unknown>) =>
      callHandoffTool(service, 'dispatch_task', args, { agent: 'claude' });
    for (const args of [
      { target: 'cody' },
      { target_id: target.id },
      { target_id: target.id, target: 'ignored' },
    ]) {
      expect(await call(args)).toMatchObject({ ok: true, payload: { status: 'fired' } });
    }
    expect(server.received).toHaveLength(3);
    for (const args of [{}, { target: '', target_id: '' }, { target: '  ' }, { target: 7 }]) {
      expect(await call(args)).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    }
    // An id passed as target_id is never read as a name.
    expect(await call({ target_id: 'cody' })).toMatchObject({ payload: { reason: 'not_granted' } });
  });

  it('reports or retries a task by target name', async () => {
    const { service, secrets, add } = await world(make());
    const { target, secret } = await add('cody-agent', ['claude'], { name: 'Cody' });
    await secrets.deleteTargetToken(target.id);
    const args = { callerAgentConnectionId: 'claude', target: 'cody' };
    const refused = await service.dispatch(args);
    expect(refused).toMatchObject({ status: 'approved', reason: 'no_token' });
    await service.setTargetToken(target.id, secret);
    const retried = { ...args, taskId: refused.taskId };
    expect(await service.dispatch(retried)).toMatchObject({ status: 'fired', fired: true });
    expect(await service.dispatch(retried)).toMatchObject({ status: 'fired', fired: false });
  });
});

describe.each(STORES)('loop protection on the $name store', ({ make }) => {
  it('refuses an Agent waking itself, but not another profile on its connection', async () => {
    const { service, store, server, events, add } = await world(make());
    const { target: self } = await add('claude', ['claude'], { name: 'Me' });
    const { target: bot } = await add('claude', ['claude'], { agentProfileId: 'p-bot' });
    const send = (targetId: string, agentProfileId?: string) =>
      service.dispatch({ callerAgentConnectionId: 'claude', targetId, agentProfileId });
    const refused = { taskId: null, fired: false, reason: 'self_dispatch_not_allowed' };
    expect(await send(self.id)).toMatchObject(refused);
    expect(await send(bot.id, 'p-bot')).toMatchObject(refused);
    expect(await store.listTasks()).toEqual([]);
    expect(server.received).toHaveLength(0);
    expect(events).toMatchObject([
      { type: 'dispatch_refused', reason: 'self_dispatch_not_allowed', granted: true },
      { type: 'dispatch_refused', reason: 'self_dispatch_not_allowed', granted: true },
    ]);
    expect(await send(bot.id)).toMatchObject({ fired: true });
    expect(await send(bot.id, 'p-other')).toMatchObject({ fired: true });
  });

  it('refuses B waking A while A waits on B, and allows it once B has reported', async () => {
    const { service, store, add } = await world(make());
    await add('a', ['b'], { name: 'A' });
    await add('b', ['a'], { name: 'B' });
    const send = (from: string, to: string) =>
      service.dispatch({ callerAgentConnectionId: from, target: to });
    const sent = await send('a', 'B');
    expect(sent.fired).toBe(true);
    expect(await store.hasOpenTaskFromTo!('a', 'b')).toBe(true);
    expect(await store.hasOpenTaskFromTo!('b', 'a')).toBe(false);
    expect(await send('b', 'A')).toMatchObject({ taskId: null, reason: 'ping_loop_detected' });
    await service.readTask(sent.taskId!, 'b');
    expect(await send('b', 'A')).toMatchObject({ taskId: null, reason: 'ping_loop_detected' });
    // More work in the same direction is not a loop.
    const more = await send('a', 'B');
    expect(more.fired).toBe(true);
    for (const taskId of [sent.taskId!, more.taskId!]) {
      await service.reportResult({
        taskId,
        runnerAgentConnectionId: 'b',
        status: 'succeeded',
        summary: 'ok',
      });
    }
    expect(await store.hasOpenTaskFromTo!('a', 'b')).toBe(false);
    expect(await send('b', 'A')).toMatchObject({ fired: true });
  });

  it('allows a chain: ChatGPT to Cody to Claude', async () => {
    const { service, add } = await world(make());
    await add('cody', ['chatgpt'], { name: 'Cody' });
    await add('claude', ['cody'], { name: 'Claude' });
    const send = (from: string, to: string) =>
      service.dispatch({ callerAgentConnectionId: from, target: to });
    expect(await send('chatgpt', 'Cody')).toMatchObject({ fired: true });
    expect(await send('cody', 'Claude')).toMatchObject({ fired: true });
  });
});

describe('stores without the optional methods', () => {
  it('filters listTargets by grant, and skips the loop check', async () => {
    const store = overrideStore(new InMemoryHandoffStore(), {
      listTargetsGrantedTo: undefined,
      hasOpenTaskFromTo: undefined,
    });
    const { service, add } = await world(store);
    const { target } = await add('b', ['a'], { name: 'B' });
    await add('a', ['b'], { name: 'A' });
    expect((await service.listTargetsForCaller('a')).map((t) => t.target_id)).toEqual([target.id]);
    expect((await service.dispatch({ callerAgentConnectionId: 'a', target: 'b' })).fired).toBe(
      true,
    );
    expect((await service.dispatch({ callerAgentConnectionId: 'b', target: 'a' })).fired).toBe(
      true,
    );
  });
});

describe('profiles on one connection, in a store that keeps the sender profile', () => {
  it('refuses a task back, and allows more tasks in the same direction', async () => {
    const inner = new InMemoryHandoffStore();
    const profiles = new Map<string, string | null>();
    const store = overrideStore(inner, {
      createTask: async (input) => {
        const task = await inner.createTask(input);
        if (task) profiles.set(task.id, input.agentProfileId ?? null);
        return task;
      },
      listTasks: async (options) =>
        (await inner.listTasks(options)).map((task) => ({
          ...task,
          agentProfileId: profiles.get(task.id) ?? null,
        })),
    });
    const { service, add } = await world(store);
    await add('shared', ['shared'], { slug: 'x', agentProfileId: 'px' });
    await add('shared', ['shared'], { slug: 'y', agentProfileId: 'py' });
    await add('shared', ['shared'], { slug: 'z', agentProfileId: 'pz' });
    const send = (agentProfileId: string, target: string) =>
      service.dispatch({ callerAgentConnectionId: 'shared', agentProfileId, target });
    expect((await send('px', 'y')).fired).toBe(true);
    expect((await send('px', 'y')).fired).toBe(true);
    expect((await send('py', 'z')).fired).toBe(true);
    expect(await send('py', 'x')).toMatchObject({ taskId: null, reason: 'ping_loop_detected' });
  });
});

describe('wake payload metadata', () => {
  it('sends the target name and profile slug, signed, only when set', async () => {
    const { service, server, add } = await world(new InMemoryHandoffStore());
    const named = await add('cody-agent', ['claude'], {
      name: 'Cody',
      agentProfileId: 'p1',
      profileSlug: 'cody',
    });
    const plain = await add('plain', ['claude']);
    for (const { target, secret } of [named, plain]) {
      const sent = await service.dispatch({
        callerAgentConnectionId: 'claude',
        targetId: target.id,
        title: 'Private title',
        instructions: 'Private instructions',
      });
      const request = server.received.at(-1)!;
      const verified = await verify({
        secret,
        rawBody: request.body,
        headers: request.headers as Record<string, string>,
        replayGuard: false,
      });
      expect(verified.ok && verified.payload).toEqual({
        event: 'dispatch_task.wake',
        task_id: sent.taskId,
        target_id: target.id,
        ...(target === named.target ? { target_name: 'Cody', profile_slug: 'cody' } : {}),
      });
    }
  });
});

describe('dispatch_task schema', () => {
  it('takes target or target_id, neither required on its own', () => {
    const schema = handoffToolDefinitions()[0]!.inputSchema;
    expect(schema.properties).toMatchObject({
      target: { type: 'string' },
      target_id: { type: 'string' },
    });
    expect(schema).not.toHaveProperty('required');
  });
});

describe('SQLite schema upgrade', () => {
  it('adds the target columns to a version 1 database and keeps its rows', async () => {
    const path = join(tempDir(), 'handoff.db');
    const seed = new SqliteHandoffStore({ path });
    const { id } = await seed.createTarget({
      agentConnectionId: 'runner',
      provider: 'signed_webhook',
      fireUrl: 'http://localhost/wake',
      name: 'Old',
    });
    await seed.grant({ targetId: id, granteeAgentConnectionId: 'claude' });
    await seed.close();
    const db = new DatabaseSync(path);
    for (const column of ['slug', 'agent_profile_id', 'profile_slug']) {
      db.exec(`ALTER TABLE dispatch_targets DROP COLUMN ${column}`);
    }
    db.exec('PRAGMA user_version = 1');
    db.close();

    const store = new SqliteHandoffStore({ path });
    expect(await store.getTarget(id)).toMatchObject({ name: 'Old', slug: null });
    const added = await store.createTarget({
      agentConnectionId: 'runner',
      provider: 'signed_webhook',
      fireUrl: 'http://localhost/wake',
      slug: 'new',
      agentProfileId: 'p1',
      profileSlug: 'cody',
    });
    await store.close();
    const reopened = new SqliteHandoffStore({ path });
    expect(await reopened.getTarget(added.id)).toMatchObject({
      slug: 'new',
      agentProfileId: 'p1',
      profileSlug: 'cody',
    });
    expect(await reopened.isGranted(id, 'claude')).toBe(true);
    await reopened.close();
    const check = new DatabaseSync(path);
    expect(check.prepare('PRAGMA user_version').get()).toEqual({
      user_version: HANDOFF_SQLITE_SCHEMA_VERSION,
    });
    check.close();
  });
});
