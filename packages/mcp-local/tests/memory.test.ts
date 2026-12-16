import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InMemoryMemoryStore, SqliteMemoryStore } from '@unisoul-ai/memory';
import {
  createLocalMcpServer,
  memoryActorFromClientInfo,
  resolveConfig,
  SERVER_INSTRUCTIONS,
  TOOL_NAMES as T,
} from '../src/index.js';
import { startSession } from './helpers.js';

describe('memory tools', () => {
  it('lists memory and memory_write without a hosted prefix', async () => {
    const session = await startSession();
    const list = await session.request('tools/list');
    const tools = list.result?.tools as Array<{
      name: string;
      annotations: { readOnlyHint: boolean };
    }>;
    const memory = tools.find((tool) => tool.name === 'memory');
    const write = tools.find((tool) => tool.name === 'memory_write');
    expect(memory?.annotations.readOnlyHint).toBe(true);
    expect(write?.annotations.readOnlyHint).toBe(false);
    expect(SERVER_INSTRUCTIONS).toContain(T.memoryWrite);
    await session.close();
  });

  it('opens the database only when a memory tool is first used', async () => {
    const session = await startSession();
    const db = join(session.home, 'memory.db');
    await session.call(T.listPersonas);
    expect(existsSync(db)).toBe(false);
    const empty = await session.call(T.memory, { action: 'search' });
    expect(empty).toEqual({
      isError: false,
      data: { action: 'search', items: [], next_cursor: null },
    });
    expect(existsSync(db)).toBe(true);
    await session.close();
  });

  it('records the host from initialize and keeps memory across sessions', async () => {
    const first = await startSession();
    await first.request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'claude-code', title: 'Claude Code', version: '2' },
    });
    const project = await first.call(T.memoryWrite, {
      action: 'create',
      type: 'project',
      title: 'Website relaunch',
    });
    expect(project.isError).toBe(false);
    expect(project.data.record).toMatchObject({ created_by_name: 'Claude Code', revision: 1 });
    const task = await first.call(T.memoryWrite, {
      action: 'create',
      type: 'task',
      title: 'Draft the launch post',
      parent_project_id: project.data.record.id,
    });
    await first.close();

    const second = await startSession({ home: first.home });
    await second.request('initialize', { clientInfo: { name: 'cursor' } });
    const updated = await second.call(T.memoryWrite, {
      action: 'update',
      id: task.data.record.id,
      expected_revision: 1,
      reason: 'Started',
      patch: { status: 'in_progress' },
    });
    expect(updated.data.record).toMatchObject({ updated_by_name: 'cursor', status: 'in_progress' });
    const history = await second.call(T.memory, { action: 'history', id: task.data.record.id });
    expect(history.data.revisions.map((revision: { client: string }) => revision.client)).toEqual([
      'cursor',
      'claude-code',
    ]);
    const found = await second.call(T.memory, { action: 'search', query: 'launch post' });
    expect(found.data.items.map((item: { id: string }) => item.id)).toEqual([task.data.record.id]);
    await second.close();
  });

  it('returns memory errors as tool errors the Agent can act on', async () => {
    const session = await startSession();
    const note = await session.call(T.memoryWrite, { action: 'create', type: 'note', title: 'N' });
    const stale = await session.call(T.memoryWrite, {
      action: 'update',
      id: note.data.record.id,
      expected_revision: 7,
      reason: 'Edit',
      patch: { body: 'x' },
    });
    expect(stale.isError).toBe(true);
    expect(stale.data.error.code).toBe('revision_conflict');
    expect(stale.data.error.message).toContain(`${T.memory} get`);
    expect(stale.data.error.details.currentRecord).toMatchObject({ revision: 1 });

    const wrongAction = await session.call(T.memory, {
      action: 'get',
      id: note.data.record.id,
      query: 'x',
    });
    expect(wrongAction.data.error.code).toBe('unknown_field');
    expect(wrongAction.data.error.message).toContain('query belongs to action=search');
    const secret = await session.call(T.memoryWrite, {
      action: 'create',
      type: 'note',
      title: 'Keys',
      body: `token ghp_${'F'.repeat(30)}`,
    });
    expect(secret.data.error.code).toBe('secret_detected');
    const unknown = await session.call(T.memory, { action: 'search', workspace_id: 'x' });
    expect(unknown.data.error.code).toBe('invalid_arguments');
    await session.close();
  });

  it('uses UNISOUL_MEMORY_DB and an injected store', async () => {
    const config = resolveConfig(
      { UNISOUL_HOME: '/tmp/lib', UNISOUL_MEMORY_DB: '~/m.db' },
      { homedir: '/home/x' },
    );
    expect(config.memoryDb).toBe('/home/x/m.db');
    expect(resolveConfig({ UNISOUL_HOME: '/tmp/lib' }).memoryDb).toBe('/tmp/lib/memory.db');

    const store = new InMemoryMemoryStore();
    const server = createLocalMcpServer({ env: { UNISOUL_HOME: '/nonexistent' }, memory: store });
    const reply = await server.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'memory_write',
        arguments: { action: 'create', type: 'note', title: 'In memory' },
      },
    });
    expect(JSON.stringify(reply)).toContain('In memory');
    expect((await store.search()).items).toHaveLength(1);
    await server.close();
    // An injected store belongs to the caller and stays open.
    expect((await store.search()).items).toHaveLength(1);
    expect(SqliteMemoryStore).toBeTypeOf('function');
  });

  it('derives the actor from clientInfo', () => {
    expect(memoryActorFromClientInfo(undefined)).toEqual({ name: 'Agent', client: null });
    expect(memoryActorFromClientInfo({ name: ' cursor ' })).toEqual({
      name: 'cursor',
      client: 'cursor',
    });
    expect(memoryActorFromClientInfo({ name: 'x'.repeat(120), title: 'X' })).toEqual({
      name: 'X',
      client: 'x'.repeat(80),
    });
  });
});
