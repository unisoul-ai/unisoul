import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { InMemoryMemoryStore, type MemoryStore } from '@unisoul-ai/memory';
import {
  isSprintView,
  SPRINT_BOARD_VIEW_HTML,
  SPRINT_BOARD_VIEW_MIME_TYPE,
  SPRINT_BOARD_VIEW_URI,
  type SprintView,
} from '@unisoul-ai/views';
import {
  createLocalMcpServer,
  MCP_APPS_EXTENSION_ID,
  SERVER_INSTRUCTIONS,
  TOOL_NAMES as T,
} from '../src/index.js';
import { startSession, type Session } from './helpers.js';

const VIEW_URI = 'ui://unisoul/sprint-board-v1.html';

interface SprintViewReply {
  isError: boolean;
  text: string;
  view: SprintView;
  raw: Record<string, unknown>;
}

async function sprintView(
  session: Session,
  args: Record<string, unknown> = {},
): Promise<SprintViewReply> {
  const reply = await session.request('tools/call', { name: T.sprintView, arguments: args });
  const result = reply.result!;
  const content = result.content as Array<{ type: string; text: string }>;
  return {
    isError: result.isError === true,
    text: content[0]!.text,
    view: result.structuredContent as SprintView,
    raw: result,
  };
}

/** A project with four tasks, three of them in the active sprint "MVP", plus a planned sprint. */
async function seed(session: Session): Promise<void> {
  const batch = await session.call(T.memoryWrite, {
    action: 'batch',
    operations: [
      { action: 'create', client_ref: 'p', type: 'project', title: 'Development' },
      {
        action: 'create',
        client_ref: 'a',
        type: 'task',
        title: 'Ship the board',
        parent_project_id: '@p',
        fields: { priority: 'high' },
        assignee: 'Claude Code',
      },
      {
        action: 'create',
        client_ref: 'b',
        type: 'task',
        title: 'Write the docs',
        parent_project_id: '@p',
        status: 'in_progress',
      },
      {
        action: 'create',
        client_ref: 'c',
        type: 'task',
        title: 'Plan the launch',
        status: 'done',
      },
      { action: 'create', type: 'task', title: 'Backlog item', parent_project_id: '@p' },
      {
        action: 'sprint_create',
        client_ref: 's',
        name: 'MVP',
        goal: 'A board people can read',
        starts_on: '2026-12-14',
        ends_on: '2026-12-28',
      },
      { action: 'sprint_assign', task_ids: ['@a', '@b', '@c'], sprint_id: '@s' },
      { action: 'sprint_start', sprint_id: '@s' },
      { action: 'sprint_create', name: 'After MVP' },
    ],
  });
  if (batch.isError) throw new Error(JSON.stringify(batch.data));
}

describe('MCP Apps: capabilities and the sprint board resource', () => {
  it('advertises resources and the UI extension, and keeps tools as they were', async () => {
    const session = await startSession();
    const init = await session.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    const capabilities = init.result?.capabilities as Record<string, unknown>;
    expect(capabilities.tools).toEqual({ listChanged: false });
    expect(capabilities.resources).toEqual({});
    expect(MCP_APPS_EXTENSION_ID).toBe('io.modelcontextprotocol/ui');
    expect(capabilities.extensions).toEqual({ 'io.modelcontextprotocol/ui': {} });
    expect(SERVER_INSTRUCTIONS).toContain(T.sprintView);
    await session.close();
  });

  it('lists the sprint board View', async () => {
    const session = await startSession();
    const list = await session.request('resources/list');
    expect(list.result?.resources).toEqual([
      expect.objectContaining({
        uri: VIEW_URI,
        mimeType: 'text/html;profile=mcp-app',
        name: 'sprint-board',
        _meta: {
          ui: {
            csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
            prefersBorder: true,
          },
        },
      }),
      expect.objectContaining({ uri: 'unisoul://workspace/context' }),
    ]);
    const templates = await session.request('resources/templates/list');
    expect(templates.result).toEqual({ resourceTemplates: [] });
    await session.close();
  });

  it('reads the View: one HTML document with the MCP Apps MIME type and _meta', async () => {
    expect(SPRINT_BOARD_VIEW_URI).toBe(VIEW_URI);
    const session = await startSession();
    const read = await session.request('resources/read', { uri: VIEW_URI });
    const contents = read.result?.contents as Array<Record<string, unknown>>;
    expect(contents).toHaveLength(1);
    const [entry] = contents;
    expect(entry).toMatchObject({
      uri: VIEW_URI,
      mimeType: SPRINT_BOARD_VIEW_MIME_TYPE,
      _meta: { ui: { prefersBorder: true, csp: { connectDomains: [] } } },
    });
    const html = entry!.text as string;
    expect(html).toBe(SPRINT_BOARD_VIEW_HTML);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('<script type="module">');
    expect(html.length).toBeGreaterThan(100_000);
    // The View carries no board data and opens no database.
    await session.close();
  });

  it('answers an unknown URI with -32002 and a missing one with invalid params', async () => {
    const session = await startSession();
    const unknown = await session.request('resources/read', { uri: 'ui://unisoul/nope.html' });
    expect(unknown.result).toBeUndefined();
    expect(unknown.error).toMatchObject({
      code: -32002,
      message: 'Resource not found',
      data: { uri: 'ui://unisoul/nope.html' },
    });
    const missing = await session.request('resources/read', {});
    expect(missing.error?.code).toBe(-32602);
    await session.close();
  });
});

describe('sprint_view', () => {
  it('is listed as a read-only tool that points at the View', async () => {
    const session = await startSession();
    const list = await session.request('tools/list');
    const tools = list.result?.tools as Array<{
      name: string;
      annotations: Record<string, unknown>;
      inputSchema: { properties: Record<string, unknown>; required?: string[] };
      _meta?: Record<string, unknown>;
    }>;
    const tool = tools.find((item) => item.name === T.sprintView)!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(tool._meta).toEqual({
      ui: { resourceUri: VIEW_URI },
      'ui/resourceUri': VIEW_URI,
    });
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual([
      'project_id',
      'sprint',
      'sprint_id',
    ]);
    expect(tool.inputSchema.required).toBeUndefined();
    // No other tool opens a View.
    expect(tools.filter((item) => item._meta !== undefined)).toHaveLength(1);
    await session.close();
  });

  it('returns the active sprint as a SprintView with a text summary', async () => {
    const session = await startSession();
    await seed(session);
    const reply = await sprintView(session);
    expect(reply.isError).toBe(false);
    expect(isSprintView(reply.view)).toBe(true);
    expect(reply.view).toMatchObject({
      schemaVersion: 1,
      sprint: {
        name: 'MVP',
        label: 'current',
        status: 'active',
        startsOn: '2026-12-14',
        endsOn: '2026-12-28',
        goal: 'A board people can read',
      },
      project: null,
      totals: { all: 3, byStatus: { not_started: 1, in_progress: 1, done: 1, waiting: 0 } },
      truncated: false,
      limit: 500,
      emptyReason: null,
    });
    expect(reply.view.columns.map((column) => column.status)).toEqual([
      'not_started',
      'in_progress',
      'waiting',
      'on_hold',
      'done',
      'archived',
    ]);
    expect(reply.view.columns[0]!.tasks).toEqual([
      {
        id: expect.any(String),
        ref: 'DEV-2',
        title: 'Ship the board',
        status: 'not_started',
        priority: 'high',
        assignee: { name: 'Claude Code' },
        area: null,
        project: { ref: '#1', title: 'Development' },
        url: null,
      },
    ]);
    expect(reply.text).toBe(
      [
        'Sprint: MVP (Current, 2026-12-14 to 2026-12-28)',
        'Goal: A board people can read',
        '3 tasks: Not started 1, In progress 1, Waiting 0, On hold 0, Done 1, Archived 0',
      ].join('\n'),
    );
    await session.close();
  });

  it('matches the memory board action for the same sprint', async () => {
    const session = await startSession();
    await seed(session);
    for (const args of [{}, { sprint: 'next' }, { sprint: 'mvp', project_id: '#1' }]) {
      const board = await session.call(T.memory, { action: 'board', ...args });
      const { view } = await sprintView(session, args);
      expect(isSprintView(view)).toBe(true);
      expect(view.sprint!.id).toBe(board.data.sprint.id);
      expect(view.sprint!.name).toBe(board.data.sprint.name);
      expect(view.totals.all).toBe(board.data.sprint.task_counts.total);
      expect(view.truncated).toBe(board.data.tasks_truncated);
      const columns = board.data.columns as Array<{
        status: string;
        tasks: Array<{ id: string; status: string }>;
      }>;
      expect(view.columns.map((column) => column.status)).toEqual(
        columns.map((column) => column.status),
      );
      for (const [index, column] of view.columns.entries()) {
        expect(column.count).toBe(board.data.sprint.task_counts.by_status[column.status] ?? 0);
        expect(column.tasks.map((task) => task.id)).toEqual(
          columns[index]!.tasks.map((task) => task.id),
        );
        expect(column.tasks.every((task) => task.status === column.status)).toBe(true);
      }
    }
    // By id too.
    const active = await sprintView(session);
    const byId = await sprintView(session, { sprint_id: active.view.sprint!.id });
    expect(byId.view.columns).toEqual(active.view.columns);
    await session.close();
  });

  it('filters tasks to a project and keeps counts for the whole sprint', async () => {
    const session = await startSession();
    await seed(session);
    const reply = await sprintView(session, { project_id: '#1' });
    expect(isSprintView(reply.view)).toBe(true);
    expect(reply.view.project).toMatchObject({ ref: '#1', title: 'Development' });
    expect(reply.view.totals.all).toBe(3);
    const listed = reply.view.columns.flatMap((column) => column.tasks);
    expect(listed.map((task) => task.title).sort()).toEqual(['Ship the board', 'Write the docs']);
    expect(reply.view.columns[4]).toMatchObject({ status: 'done', count: 1, tasks: [] });
    expect(reply.text).toContain('Project: Development (#1)');
    expect(reply.text).toContain(
      'Counts cover the whole sprint; the board lists the 2 in Development.',
    );
    await session.close();
  });

  it('says so when there is nothing to show', async () => {
    const session = await startSession();
    const none = await sprintView(session);
    expect(none.isError).toBe(false);
    expect(isSprintView(none.view)).toBe(true);
    expect(none.view).toMatchObject({ sprint: null, emptyReason: 'no_active_sprint' });
    expect(none.view.totals.all).toBe(0);
    expect(none.text).toBe('There is no active sprint.');

    await seed(session);
    const next = await sprintView(session, { sprint: 'next' });
    expect(next.view).toMatchObject({
      sprint: { name: 'After MVP', label: 'next', status: 'planned' },
      emptyReason: 'sprint_empty',
    });
    expect(next.text).toBe('Sprint: After MVP (Next)\nThis sprint has no tasks yet.');

    const slug = await sprintView(session, { sprint: 'no-such-sprint' });
    expect(slug.isError).toBe(false);
    expect(isSprintView(slug.view)).toBe(true);
    expect(slug.view).toMatchObject({ sprint: null, emptyReason: 'not_found' });
    expect(slug.text).toBe('No sprint "no-such-sprint" was found.');

    const id = await sprintView(session, { sprint_id: '00000000-0000-4000-8000-000000000000' });
    expect(id.view).toMatchObject({ sprint: null, emptyReason: 'not_found' });
    expect(id.text).toBe('No sprint with that id.');
    await session.close();
  });

  it('notes a truncated board', async () => {
    const store = new InMemoryMemoryStore();
    const real = store.getBoard.bind(store);
    store.getBoard = async (...args) => ({ ...(await real(...args)), tasksTruncated: true });
    const server = createLocalMcpServer({ env: { UNISOUL_HOME: await home() }, memory: store });
    const call = async (name: string, args: Record<string, unknown>) =>
      (
        (await server.handle({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        })) as { result: Record<string, unknown> }
      ).result;
    await call(T.memoryWrite, {
      action: 'batch',
      operations: [
        { action: 'create', client_ref: 't', type: 'task', title: 'One' },
        { action: 'sprint_create', client_ref: 's', name: 'Big' },
        { action: 'sprint_assign', task_ids: ['@t'], sprint_id: '@s' },
        { action: 'sprint_start', sprint_id: '@s' },
      ],
    });
    const result = await call(T.sprintView, {});
    expect(isSprintView(result.structuredContent)).toBe(true);
    expect(result.structuredContent).toMatchObject({ truncated: true, limit: 500 });
    expect((result.content as Array<{ text: string }>)[0]!.text).toContain(
      "Truncated: the board lists 1 of the sprint's 1 tasks (limit 500).",
    );
    await server.close();
  });

  it('only reads: it calls getRecord and getBoard and nothing else', async () => {
    const store = new InMemoryMemoryStore();
    const called: string[] = [];
    const watched = new Proxy(store, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          called.push(String(property));
          return (value as (...rest: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as MemoryStore;
    const server = createLocalMcpServer({ env: { UNISOUL_HOME: await home() }, memory: watched });
    const call = (name: string, args: Record<string, unknown>) =>
      server.handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }) as Promise<{ result: Record<string, unknown> }>;
    await call(T.memoryWrite, {
      action: 'batch',
      operations: [
        { action: 'create', client_ref: 'p', type: 'project', title: 'Development' },
        { action: 'create', client_ref: 't', type: 'task', title: 'One', parent_project_id: '@p' },
        { action: 'sprint_create', client_ref: 's', name: 'MVP' },
        { action: 'sprint_assign', task_ids: ['@t'], sprint_id: '@s' },
        { action: 'sprint_start', sprint_id: '@s' },
      ],
    });
    const before = JSON.stringify(await store.search());
    called.length = 0;

    await call(T.sprintView, {});
    await call(T.sprintView, { project_id: '#1' });
    await call(T.sprintView, { sprint: 'next' });
    await call(T.sprintView, { sprint: 'nope' });
    expect([...new Set(called)].sort()).toEqual(['getBoard', 'getRecord']);
    expect(JSON.stringify(await store.search())).toBe(before);
    await server.close();
  });

  it('returns tool errors for bad arguments and a project that does not exist', async () => {
    const session = await startSession();
    await seed(session);
    const both = await session.call(T.sprintView, { sprint: 'active', sprint_id: 'x' });
    expect(both.isError).toBe(true);
    expect(both.data.error.code).toBe('validation_failed');
    const unknown = await session.call(T.sprintView, { action: 'board' });
    expect(unknown.data.error.code).toBe('invalid_arguments');
    const typed = await session.call(T.sprintView, { sprint: 3 });
    expect(typed.data.error.code).toBe('invalid_arguments');
    const project = await session.call(T.sprintView, { project_id: '#999' });
    expect(project.isError).toBe(true);
    expect(project.data.error.code).toBe('not_found');
    const notProject = await session.call(T.sprintView, { project_id: 'DEV-2' });
    expect(notProject.isError).toBe(true);
    expect(notProject.data.error.code).toBe('validation_failed');
    await session.close();
  });

  it('returns a tool error, like the memory tools, when memory cannot be opened', async () => {
    const dir = await home();
    const blocker = join(dir, 'not-a-directory');
    await writeFile(blocker, 'x');
    const session = await startSession({
      env: { UNISOUL_MEMORY_DB: join(blocker, 'memory.db') },
    });
    const memory = await session.call(T.memory, { action: 'board' });
    const view = await session.call(T.sprintView);
    expect(memory.isError).toBe(true);
    expect(view.isError).toBe(true);
    expect(view.data.error.code).toBe(memory.data.error.code);
    expect(view.data.error.message).toEqual(expect.any(String));
    // The protocol is still up.
    expect((await session.request('ping')).result).toEqual({});
    await session.close();
  });
});

function home(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'unisoul-mcp-view-'));
}
