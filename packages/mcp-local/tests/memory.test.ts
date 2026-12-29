import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { InMemoryMemoryStore, SqliteMemoryStore, WORKSPACE_FILE_LIMITS } from '@unisoul-ai/memory';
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

  it.skipIf(process.platform === 'win32')(
    'keeps memory.db owner-only in the library root and leaves a path elsewhere alone',
    async () => {
      const mode = (path: string) => statSync(path).mode & 0o777;
      const home = join(await mkdtemp(join(tmpdir(), 'unisoul-mcp-perm-')), 'home');
      const inside = await startSession({ home });
      await inside.call(T.memory, { action: 'search' });
      expect(mode(home)).toBe(0o700);
      expect(mode(join(home, 'memory.db'))).toBe(0o600);
      await inside.close();

      const custom = join(await mkdtemp(join(tmpdir(), 'unisoul-mcp-custom-')), 'custom');
      mkdirSync(custom, { mode: 0o755 });
      chmodSync(custom, 0o755);
      const db = join(custom, 'memory.db');
      writeFileSync(db, '');
      chmodSync(db, 0o644);
      const outside = await startSession({ env: { UNISOUL_MEMORY_DB: db } });
      await outside.call(T.memory, { action: 'search' });
      expect(mode(custom)).toBe(0o755);
      expect(mode(db)).toBe(0o644);
      await outside.close();
    },
  );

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

  it('documents the PM actions and runs refs, batch and boards end to end', async () => {
    const session = await startSession();
    const list = await session.request('tools/list');
    const tools = list.result?.tools as Array<{
      name: string;
      description: string;
      inputSchema: { properties: Record<string, { description?: string; enum?: string[] }> };
    }>;
    const read = tools.find((tool) => tool.name === T.memory)!;
    const write = tools.find((tool) => tool.name === T.memoryWrite)!;
    expect(read.inputSchema.properties.action!.enum).toEqual(
      expect.arrayContaining(['board', 'assignees']),
    );
    expect(write.inputSchema.properties.action!.enum).toEqual(
      expect.arrayContaining(['sprint_merge', 'batch']),
    );
    expect(write.inputSchema.properties.reason!.description).toContain('Required for update');
    expect(write.description).toContain('update: id, expected_revision, reason');

    await session.request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'claude-code', title: 'Claude Code', version: '2' },
    });
    const batch = await session.call(T.memoryWrite, {
      action: 'batch',
      operations: [
        { action: 'create', client_ref: 'p', type: 'project', title: 'Development' },
        {
          action: 'create',
          type: 'task',
          title: 'Ship',
          parent_project_id: '@p',
          assignee: 'Claude Code',
        },
        { action: 'sprint_create', client_ref: 's', name: 'MVP' },
        { action: 'sprint_assign', task_ids: ['DEV-2'], sprint_id: '@s' },
        { action: 'sprint_start', sprint_id: '@s' },
      ],
    });
    expect(batch.isError).toBe(false);
    expect(batch.data.refs.p).toMatchObject({ ref: '#1' });
    const board = await session.call(T.memory, { action: 'board', sprint: 'current' });
    expect(board.data.sprint).toMatchObject({ name: 'MVP', label: 'Current', scope: 'workspace' });
    const mine = await session.call(T.memory, { action: 'search', assigned_to_me: true });
    expect(mine.data.items[0]).toMatchObject({ ref: 'DEV-2', assignee: { kind: 'text' } });
    await session.close();
  });

  it('separates Knowledge Hubs from other records on search', async () => {
    const session = await startSession();
    const list = await session.request('tools/list');
    const read = (
      list.result?.tools as Array<{
        name: string;
        inputSchema: { properties: Record<string, { enum?: string[] }> };
      }>
    ).find((tool) => tool.name === T.memory)!;
    expect(read.inputSchema.properties.hub!.enum).toEqual(['exclude', 'only']);

    for (const title of ['Company', 'Plain']) {
      await session.call(T.memoryWrite, { action: 'create', type: 'note', title });
    }
    await session.call(T.memoryWrite, { action: 'add_company_hub', id: '#1' });
    const only = await session.call(T.memory, { action: 'search', hub: 'only' });
    expect(only.data.items).toMatchObject([{ title: 'Company', is_company_hub: true }]);
    const rest = await session.call(T.memory, { action: 'search', hub: 'exclude' });
    expect(rest.data.items).toMatchObject([{ title: 'Plain', is_company_hub: false }]);
    const bad = await session.call(T.memory, { action: 'search', hub: 'all' });
    expect(bad).toMatchObject({ isError: true, data: { error: { code: 'validation_failed' } } });
    await session.close();
  });

  it('keeps Files next to the database and cites them across sessions', async () => {
    const first = await startSession();
    const list = await first.request('tools/list');
    const actions = (
      list.result?.tools as Array<{
        name: string;
        inputSchema: { properties: Record<string, { enum?: string[] }> };
      }>
    )
      .filter((tool) => tool.name === T.memory || tool.name === T.memoryWrite)
      .flatMap((tool) => tool.inputSchema.properties.action!.enum!);
    expect(actions).toEqual(expect.arrayContaining(['files', 'file_content', 'add_file']));
    expect(SERVER_INSTRUCTIONS).toContain(`${T.memoryWrite} action=cite_file`);

    const added = await first.call(T.memoryWrite, {
      action: 'add_file',
      filename: 'interview.md',
      mime_type: 'text/markdown',
      content: '# Interview',
    });
    expect(added).toMatchObject({ isError: false, data: { created: true } });
    const { id, sha256 } = added.data.file;
    const source = await first.call(T.memoryWrite, {
      action: 'create',
      type: 'source',
      title: 'Interview',
      fields: { file_id: id },
    });
    expect(source.isError).toBe(false);
    await first.close();
    const blobs = readdirSync(join(first.home, 'memory-files'), { recursive: true }).map(String);
    expect(blobs.some((path) => path.endsWith(sha256))).toBe(true);

    const second = await startSession({ home: first.home });
    const content = await second.call(T.memory, { action: 'file_content', file_id: id });
    expect(content.data.text).toBe('# Interview');
    const citations = await second.call(T.memory, { action: 'file_citations', file_id: id });
    expect(citations.data.citations).toMatchObject([
      { origin: 'source_field', record: { title: 'Interview' } },
    ]);
    const refused = await second.call(T.memory, { action: 'file', file_id: 'interview.md' });
    expect(refused).toMatchObject({
      isError: true,
      data: { error: { code: 'validation_failed' } },
    });
    await second.close();
  });

  it('returns an image as a block, and the local path of other Files', async () => {
    const session = await startSession();
    const add = async (filename: string, mimeType: string, bytes: Uint8Array) => {
      const added = await session.call(T.memoryWrite, {
        action: 'add_file',
        filename,
        mime_type: mimeType,
        content_base64: Buffer.from(bytes).toString('base64'),
      });
      return added.data.file as { id: string; sha256: string };
    };
    const read = async (id: string) => {
      const { result } = await session.request('tools/call', {
        name: T.memory,
        arguments: { action: 'file_content', file_id: id },
      });
      const content = result!.content as Array<Record<string, string>>;
      return { result: result!, content, data: JSON.parse(content[0]!.text!) };
    };

    const pixels = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff]);
    const image = await add('a.png', 'image/png', pixels);
    const shown = await read(image.id);
    expect(shown.data).toMatchObject({ content_available: true, file: { id: image.id } });
    expect(shown.content.slice(1)).toEqual([
      { type: 'image', data: Buffer.from(pixels).toString('base64'), mimeType: 'image/png' },
    ]);
    expect(shown.result).not.toHaveProperty('structuredContent');
    expect(shown.result).not.toHaveProperty('isError');

    const large = new Uint8Array(WORKSPACE_FILE_LIMITS.inlineImageBytesMax + 1).fill(255);
    for (const [name, type, bytes] of [
      ['a.mp4', 'video/mp4', Uint8Array.from([0, 255])],
      ['large.png', 'image/png', large],
    ] as const) {
      const file = await add(name, type, bytes);
      const { content, data } = await read(file.id);
      expect(content).toHaveLength(1);
      expect(data).toMatchObject({ content_available: false, single_file: true });
      expect(data.local_path.startsWith(join(session.home, 'memory-files'))).toBe(true);
      expect(data.file_uri).toBe(pathToFileURL(data.local_path).href);
      expect(readFileSync(data.local_path).equals(bytes)).toBe(true);

      await session.call(T.memoryWrite, {
        action: 'archive_file',
        file_id: file.id,
        reason: 'Old',
      });
      const archived = await read(file.id);
      expect(archived.data).toMatchObject({ content_available: false });
      expect(archived.data).not.toHaveProperty('local_path');
    }
    await session.close();
  });

  it('links records to the web when UNISOUL_MEMORY_WEB_URL is set', async () => {
    expect(resolveConfig({ UNISOUL_MEMORY_WEB_URL: 'https://unisoul.example' })).toMatchObject({
      memoryWebBaseUrl: 'https://unisoul.example',
    });
    expect(resolveConfig({}).memoryWebBaseUrl).toBeUndefined();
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
