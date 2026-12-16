import { existsSync, statSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CLAUDE_CODE_ROUTINE_FIRE_PREFIX,
  FileSecretStore,
  HandoffService,
  SqliteHandoffStore,
} from '@unisoul-ai/handoff';
import {
  createLocalMcpServer,
  resolveConfig,
  SERVER_INSTRUCTIONS,
  TOOL_NAMES as T,
} from '../src/index.js';
import { startSession } from './helpers.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** A local stand-in for the routine fire endpoint. No real network. */
async function routineServer() {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      bodies.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'routine_fire', claude_code_session_id: 's1' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return {
    bodies,
    fetchImpl: (url: string, init: RequestInit) =>
      fetch(url.replace(CLAUDE_CODE_ROUTINE_FIRE_PREFIX, `${origin}/`), init),
  };
}

type Reply = { result?: { content: { text: string }[]; isError?: boolean } };

describe('handoff tools', () => {
  it('lists the four handoff tools without a hosted prefix', async () => {
    const session = await startSession();
    const list = await session.request('tools/list');
    const names = (list.result?.tools as { name: string }[]).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(['dispatch_task', 'get_dispatch_task', 'read_task', 'report_result']),
    );
    expect(SERVER_INSTRUCTIONS).toContain(T.dispatchTask);
    await session.close();
  });

  it('opens handoff.db only when a handoff tool is first used, owner-only', async () => {
    const session = await startSession();
    const db = join(session.home, 'handoff.db');
    await session.call(T.listPersonas);
    expect(existsSync(db)).toBe(false);
    const reply = await session.call(T.getDispatchTask, { task_id: 'missing' });
    expect(reply).toMatchObject({ isError: true, data: { error: { code: 'task_not_found' } } });
    expect(existsSync(db)).toBe(true);
    if (process.platform !== 'win32') expect(statSync(db).mode & 0o777).toBe(0o600);
    await session.close();
  });

  it('dispatches as the host Agent and lets the runner read and report', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unisoul-mcp-handoff-'));
    const routine = await routineServer();
    const config = resolveConfig({ UNISOUL_HOME: home });
    const service = new HandoffService({
      store: new SqliteHandoffStore({ path: config.handoffDb! }),
      secrets: new FileSecretStore({ dir: config.handoffSecretsDir! }),
      fetchImpl: routine.fetchImpl,
    });
    const { target } = await service.addTarget({
      agentConnectionId: 'nightly-routine',
      provider: 'claude_code_routine',
      fireUrl: `${CLAUDE_CODE_ROUTINE_FIRE_PREFIX}trig_01Test/fire`,
      token: 'test-only-routine-token',
    });
    await service.grant(target.id, 'claude-code');

    const call = async (
      server: ReturnType<typeof createLocalMcpServer>,
      name: string,
      args: object,
    ) => {
      const reply = (await server.handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      })) as Reply;
      return {
        isError: reply.result?.isError ?? false,
        data: JSON.parse(reply.result!.content[0]!.text),
      };
    };

    const waker = createLocalMcpServer({ config, handoff: service });
    await waker.handle({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { clientInfo: { name: 'claude-code' } },
    });
    const sent = await call(waker, T.dispatchTask, {
      target_id: target.id,
      title: 'T',
      instructions: 'Do the thing',
    });
    expect(sent).toMatchObject({ isError: false, data: { status: 'fired', fired: true } });
    expect(JSON.parse(routine.bodies[0]!)).toEqual({ text: sent.data.task_id });

    const runner = createLocalMcpServer({
      config: { ...config, agentId: 'nightly-routine' },
      handoff: service,
    });
    const read = await call(runner, T.readTask, { task_id: sent.data.task_id });
    expect(read.data).toMatchObject({ instructions: 'Do the thing', status: 'running' });
    expect(await call(waker, T.readTask, { task_id: sent.data.task_id })).toMatchObject({
      isError: true,
      data: { error: { code: 'task_not_found' } },
    });
    const reported = await call(runner, T.reportResult, {
      task_id: sent.data.task_id,
      status: 'succeeded',
      summary: 'Done',
    });
    expect(reported.data).toEqual({ task_id: sent.data.task_id, status: 'succeeded' });
    const checked = await call(waker, T.getDispatchTask, { task_id: sent.data.task_id });
    expect(checked.data).toMatchObject({ status: 'succeeded', result: { summary: 'Done' } });
    await waker.close();
    await runner.close();
    await service.store.close();
  });
});
