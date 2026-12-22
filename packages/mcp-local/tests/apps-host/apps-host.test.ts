// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getToolUiResourceUri } from '@modelcontextprotocol/ext-apps/app-bridge';
import type {
  McpUiHostCapabilities,
  McpUiHostContext,
  McpUiStyles,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import { isSprintView, type SprintView } from '@unisoul-ai/views';
import { MCP_APPS_EXTENSION_ID, TOOL_NAMES as T } from '../../src/index.js';
import {
  connectServer,
  mountView,
  until,
  VIEW_MIME_TYPE,
  type MountedView,
  type ServerConnection,
  type ToolResult,
} from './host.js';

const VIEW_URI = 'ui://unisoul/sprint-board-v1.html';
const MEMORY_WEB_URL = 'https://memory.example.test';
const FULL_HOST: McpUiHostCapabilities = { serverTools: {}, openLinks: {} };

const schemaPath = createRequire(import.meta.url).resolve(
  '@unisoul-ai/views/schema/sprint-view.v1.json',
);
const validateSprintView = new AjvJsonSchemaValidator().getValidator(
  JSON.parse(readFileSync(schemaPath, 'utf8')) as never,
);

async function write(server: ServerConnection, args: Record<string, unknown>) {
  const reply = await server.callTool(T.memoryWrite, args);
  const data = JSON.parse(reply.content[0]?.text ?? 'null') as {
    refs?: Record<string, { id: string }>;
  };
  if (reply.isError) throw new Error(JSON.stringify(data));
  return data;
}

/**
 * A project with five tasks. Four are in the active sprint "Sprint 5", spread
 * over three columns; "Sprint 6" is planned and empty.
 */
async function seed(server: ServerConnection): Promise<Record<string, { id: string }>> {
  const batch = await write(server, {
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
        title: 'Check the hosts',
        parent_project_id: '@p',
        status: 'in_progress',
      },
      { action: 'create', client_ref: 'd', type: 'task', title: 'Plan the launch', status: 'done' },
      { action: 'create', type: 'task', title: 'Backlog item', parent_project_id: '@p' },
      {
        action: 'sprint_create',
        client_ref: 's',
        name: 'Sprint 5',
        goal: 'A board every host can show',
        starts_on: '2026-12-14',
        ends_on: '2026-12-28',
      },
      { action: 'sprint_assign', task_ids: ['@a', '@b', '@c', '@d'], sprint_id: '@s' },
      { action: 'sprint_start', sprint_id: '@s' },
      { action: 'sprint_create', name: 'Sprint 6' },
    ],
  });
  return batch.refs ?? {};
}

/** The board as the reader sees it: each column's status, count and card titles. */
function shownBoard(doc: Document) {
  return [...doc.querySelectorAll('.usb-column')].map((column) => ({
    status: column.getAttribute('data-status'),
    count: Number(column.querySelector('.usb-count')?.textContent),
    titles: [...column.querySelectorAll('.usb-card-title')].map((title) => title.textContent),
  }));
}

/** The same, from the SprintView the tool returned. */
function expectedBoard(view: SprintView) {
  return view.columns.map((column) => ({
    status: column.status,
    count: column.count,
    titles: column.tasks.map((task) => task.title),
  }));
}

const text = (doc: Document, selector: string) =>
  [...doc.querySelectorAll(selector)].map((element) => element.textContent?.trim() ?? '');

const refreshButton = (doc: Document) =>
  [...doc.querySelectorAll('button')].find((button) => /refresh/i.test(button.textContent ?? ''));

let server: ServerConnection;
let refs: Record<string, { id: string }>;
let html: string;
let tool: Awaited<ReturnType<ServerConnection['client']['listTools']>>['tools'][number];
const mounted: MountedView[] = [];

interface ShowOptions {
  from?: ServerConnection;
  /** null: a host that proxies nothing to the server. */
  proxy?: null;
  capabilities?: McpUiHostCapabilities;
  context?: McpUiHostContext;
  size?: { width: number; height: number };
  /** The result the host passes on. Defaults to what the server returned; null sends none. */
  deliver?: ToolResult | null;
}

/** Do what a host does: call the tool, load the View, hand it the input and the result. */
async function show(args: Record<string, unknown> = {}, options: ShowOptions = {}) {
  const from = options.from ?? server;
  const result = await from.callTool(T.sprintView, args);
  const view = await mountView({
    html,
    client: options.proxy === null ? null : from.client,
    capabilities: options.capabilities ?? FULL_HOST,
    context: { theme: 'light', toolInfo: { tool }, ...options.context },
    ...(options.size ? { size: options.size } : {}),
  });
  mounted.push(view);
  await view.initialized;
  await view.bridge.sendToolInput({ arguments: args });
  const deliver = options.deliver === undefined ? result : options.deliver;
  if (deliver) await view.bridge.sendToolResult(deliver as never);
  return { view, doc: view.document, result, board: result.structuredContent as SprintView };
}

beforeAll(async () => {
  // The ext-apps transports log every message at debug level.
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  server = await connectServer({ env: { UNISOUL_MEMORY_WEB_URL: MEMORY_WEB_URL } });
  refs = await seed(server);
  const read = await server.client.readResource({ uri: VIEW_URI });
  html = (read.contents[0] as { text: string }).text;
  tool = (await server.client.listTools()).tools.find((item) => item.name === T.sprintView)!;
});

/** Close what is shown, and check the View logged no error and touched no network API. */
async function closeViews(): Promise<void> {
  const views = mounted.splice(0);
  for (const view of views) await view.close();
  for (const view of views) {
    expect(view.errors).toEqual([]);
    expect(view.network).toEqual([]);
  }
}

afterEach(closeViews);

afterAll(async () => {
  await server.close();
  vi.restoreAllMocks();
});

describe('the server, as a host connects to it over stdio', () => {
  it('advertises resources and the MCP Apps extension on initialize', () => {
    const capabilities = server.client.getServerCapabilities() as Record<string, unknown>;
    expect(capabilities.resources).toEqual({});
    expect(capabilities.tools).toEqual({ listChanged: false });
    expect(capabilities.extensions).toEqual({ [MCP_APPS_EXTENSION_ID]: {} });
    expect(server.client.getServerVersion()).toMatchObject({ name: 'unisoul-local' });
  });

  it('lists sprint_view with the View it opens', () => {
    expect(tool._meta).toMatchObject({
      ui: { resourceUri: VIEW_URI },
      'ui/resourceUri': VIEW_URI,
    });
    // The lookup a host built on ext-apps uses.
    expect(getToolUiResourceUri(tool)).toBe(VIEW_URI);
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
  });

  it('serves the View with the MCP Apps MIME type and a strict CSP', async () => {
    const list = await server.client.listResources();
    expect(list.resources).toEqual([
      expect.objectContaining({ uri: VIEW_URI, mimeType: VIEW_MIME_TYPE }),
      expect.objectContaining({ uri: 'unisoul://workspace/context', mimeType: 'text/markdown' }),
    ]);
    const read = await server.client.readResource({ uri: VIEW_URI });
    expect(read.contents).toHaveLength(1);
    const [entry] = read.contents as Array<Record<string, unknown>>;
    expect(entry).toMatchObject({
      uri: VIEW_URI,
      mimeType: VIEW_MIME_TYPE,
      _meta: {
        ui: {
          csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
          prefersBorder: true,
        },
      },
    });
    expect(entry!.text).toBe(html);
    expect(html.startsWith('<!doctype html>')).toBe(true);
  });

  it('returns a SprintView v1 as structuredContent, with a text summary', async () => {
    const result = await server.callTool(T.sprintView);
    expect(result.isError).not.toBe(true);
    expect(isSprintView(result.structuredContent)).toBe(true);
    expect(validateSprintView(result.structuredContent)).toMatchObject({ valid: true });
    expect(result.structuredContent).toMatchObject({
      schemaVersion: 1,
      sprint: { name: 'Sprint 5', label: 'current' },
      totals: { all: 4 },
    });
    expect(result.content[0]?.text).toContain('Sprint: Sprint 5 (Current');
    expect(result.content[0]?.text).toContain(
      '4 tasks: Not started 1, In progress 2, Waiting 0, On hold 0, Done 1, Archived 0',
    );
  });
});

describe('the View in a host', () => {
  it('completes the handshake and shows the board the tool returned', async () => {
    const { view, doc, board } = await show();
    expect(view.bridge.getAppVersion()).toMatchObject({ name: 'unisoul-sprint-board' });
    expect(view.bridge.getAppCapabilities()).toBeDefined();

    await until(() => expect(doc.querySelectorAll('.usb-column')).toHaveLength(6));
    expect(shownBoard(doc)).toEqual(expectedBoard(board));
    expect(shownBoard(doc)).toEqual([
      { status: 'not_started', count: 1, titles: ['Ship the board'] },
      { status: 'in_progress', count: 2, titles: expect.arrayContaining(['Write the docs']) },
      { status: 'waiting', count: 0, titles: [] },
      { status: 'on_hold', count: 0, titles: [] },
      { status: 'done', count: 1, titles: ['Plan the launch'] },
      { status: 'archived', count: 0, titles: [] },
    ]);
    expect(text(doc, '.usb-title')[0]).toContain('Sprint 5');
    expect(text(doc, '.usb-goal')[0]).toContain('A board every host can show');
    expect(doc.querySelectorAll('.usb-card')).toHaveLength(4);
    expect(doc.body.textContent).not.toContain('Backlog item');
    expect(doc.querySelector('[data-kind="error"]')).toBeNull();
  });

  it('follows the host theme, a theme change and the host style variables', async () => {
    const { view, doc } = await show(
      {},
      {
        context: {
          theme: 'dark',
          styles: {
            variables: {
              '--color-background-primary': 'rgb(10, 10, 10)',
            } as unknown as McpUiStyles,
          },
        },
      },
    );
    const root = doc.documentElement;
    await until(() => expect(doc.querySelector('.usb')?.getAttribute('data-theme')).toBe('dark'));
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    expect(root.style.getPropertyValue('--color-background-primary')).toBe('rgb(10, 10, 10)');

    view.bridge.setHostContext({ theme: 'light', toolInfo: { tool } });
    await until(() => expect(doc.querySelector('.usb')?.getAttribute('data-theme')).toBe('light'));
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(root.style.colorScheme).toBe('light');
    // The board is still there after the change.
    expect(doc.querySelectorAll('.usb-card')).toHaveLength(4);
  });

  it('reports its size, and takes a narrow width and safe-area insets', async () => {
    const { view, doc } = await show({}, { size: { width: 800, height: 420 } });
    await until(() => expect(view.sizes.at(-1)).toEqual({ width: 800, height: 420 }));

    view.bridge.setHostContext({
      theme: 'light',
      toolInfo: { tool },
      containerDimensions: { width: 320, maxHeight: 600 },
      safeAreaInsets: { top: 12, right: 8, bottom: 34, left: 8 },
    });
    await until(() => expect(doc.body.style.padding).toBe('12px 8px 34px'));
    view.resize({ width: 320, height: 1280 });
    await until(() => expect(view.sizes.at(-1)).toEqual({ width: 320, height: 1280 }));
    expect(doc.querySelectorAll('.usb-column')).toHaveLength(6);
    expect(doc.querySelectorAll('.usb-card')).toHaveLength(4);
  });

  it('reads the board again through the host when Refresh is pressed', async () => {
    const { view, doc } = await show({ sprint: 'active' });
    await until(() => expect(doc.querySelectorAll('.usb-card')).toHaveLength(4));
    const before = shownBoard(doc);
    expect(before[0]).toMatchObject({ status: 'not_started', count: 1 });

    const record = await server.callTool(T.memory, { action: 'get', id: refs.a!.id });
    const { record: task } = JSON.parse(record.content[0]!.text!) as {
      record: { revision: number };
    };
    await write(server, {
      action: 'update',
      id: refs.a!.id,
      expected_revision: task.revision,
      patch: { status: 'done' },
      reason: 'Shipped',
    });

    const button = refreshButton(doc);
    expect(button).toBeDefined();
    view.click(button!);
    await until(() =>
      expect(shownBoard(doc)).toEqual([
        { status: 'not_started', count: 0, titles: [] },
        before[1],
        before[2],
        before[3],
        { status: 'done', count: 2, titles: expect.arrayContaining(['Ship the board']) },
        before[5],
      ]),
    );
    // The same tool with the same arguments, and nothing else.
    expect(view.toolCalls).toEqual([{ name: T.sprintView, arguments: { sprint: 'active' } }]);
    expect(doc.querySelector('[data-kind="error"]')).toBeNull();
  });

  it('offers no Refresh in a host that cannot call server tools', async () => {
    const { view, doc } = await show({}, { proxy: null, capabilities: { openLinks: {} } });
    await until(() => expect(doc.querySelectorAll('.usb-card')).toHaveLength(4));
    expect(refreshButton(doc)).toBeUndefined();
    expect(doc.querySelectorAll('button')).toHaveLength(0);
    expect(view.toolCalls).toEqual([]);
  });

  it('asks the host to open a task link', async () => {
    const { view, doc, board } = await show();
    const url = board.columns.flatMap((column) => column.tasks)[0]!.url!;
    expect(url.startsWith(`${MEMORY_WEB_URL}/`)).toBe(true);
    const link = await until(() => {
      const found = doc.querySelector<HTMLAnchorElement>('.usb-card-title a');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(link.getAttribute('href')).toBe(url);
    view.click(link);
    await until(() => expect(view.openedLinks).toEqual([url]));
  });

  it('leaves links to the browser in a host that does not open them', async () => {
    const { view, doc } = await show({}, { capabilities: { serverTools: {} } });
    const link = await until(() => {
      const found = doc.querySelector<HTMLAnchorElement>('.usb-card-title a');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    let prevented = true;
    link.addEventListener('click', (event) => {
      prevented = event.defaultPrevented;
      // jsdom cannot follow a link; stop it trying.
      event.preventDefault();
    });
    view.click(link);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prevented).toBe(false);
    expect(view.openedLinks).toEqual([]);
    // Refresh is still offered: the two capabilities are independent.
    expect(refreshButton(doc)).toBeDefined();
  });

  it('shows the server message for a tool error', async () => {
    const { doc, result } = await show({ project_id: 'no-such-project' });
    expect(result.isError).toBe(true);
    const message = await until(() => {
      const state = doc.querySelector('.usb-state[data-kind="error"]');
      expect(state).not.toBeNull();
      return state!.textContent ?? '';
    });
    expect(message).toContain('The sprint board could not be shown');
    expect(doc.querySelectorAll('.usb-column')).toHaveLength(0);
  });

  it('says so when the call is cancelled before a result', async () => {
    const { view, doc } = await show({}, { deliver: null });
    expect(text(doc, '.usb-state-title')).toEqual(['Loading the sprint board…']);
    await view.bridge.sendToolCancelled({ reason: 'The user stopped the call.' });
    await until(() =>
      expect(text(doc, '.usb-state[data-kind="error"]')[0]).toContain(
        'The request for the board was cancelled.',
      ),
    );
  });

  it('shows an error, not a broken board, for a malformed result', async () => {
    const good = await server.callTool(T.sprintView);
    const cases: ToolResult[] = [
      // A host that passes on the text and drops structuredContent.
      { content: good.content },
      // A board from some other version of the contract.
      {
        content: good.content,
        structuredContent: { ...(good.structuredContent as object), schemaVersion: 2 },
      },
      // Columns that are not columns.
      {
        content: good.content,
        structuredContent: { ...(good.structuredContent as object), columns: 'six' },
      },
    ];
    for (const deliver of cases) {
      const { doc } = await show({}, { deliver });
      await until(() =>
        expect(text(doc, '.usb-state[data-kind="error"]')[0]).toContain(
          'The board data was missing or not in the expected format.',
        ),
      );
      expect(doc.querySelectorAll('.usb-column')).toHaveLength(0);
      await closeViews();
    }
  });

  it('shows an empty sprint as empty', async () => {
    const { doc, board } = await show({ sprint: 'next' });
    expect(board).toMatchObject({ sprint: { name: 'Sprint 6' }, emptyReason: 'sprint_empty' });
    await until(() =>
      expect(doc.querySelector('.usb-state[data-kind="sprint_empty"]')).not.toBeNull(),
    );
    expect(text(doc, '.usb-title')[0]).toContain('Sprint 6');
    expect(doc.querySelectorAll('.usb-column')).toHaveLength(0);
  });

  it('says there is no active sprint for a store without one', async () => {
    const empty = await connectServer();
    try {
      const { doc, board, result } = await show({}, { from: empty });
      expect(board).toMatchObject({ sprint: null, emptyReason: 'no_active_sprint' });
      expect(result.content[0]?.text).toBe('There is no active sprint.');
      await until(() =>
        expect(doc.querySelector('.usb-state[data-kind="no_active_sprint"]')).not.toBeNull(),
      );
      expect(doc.querySelectorAll('.usb-column')).toHaveLength(0);
    } finally {
      await closeViews();
      await empty.close();
    }
  });

  it('notes a truncated board and still shows the first 500 tasks', async () => {
    const big = await connectServer();
    try {
      const start = await write(big, {
        action: 'batch',
        operations: [
          { action: 'sprint_create', client_ref: 's', name: 'Big' },
          { action: 'sprint_start', sprint_id: '@s' },
        ],
      });
      const sprintId = start.refs!.s!.id;
      for (let done = 0; done < 501; done += 50) {
        const count = Math.min(50, 501 - done);
        const tasks = Array.from({ length: count }, (_, index) => ({
          action: 'create',
          client_ref: `t${index}`,
          type: 'task',
          title: `Task ${done + index + 1}`,
        }));
        await write(big, {
          action: 'batch',
          operations: [
            ...tasks,
            {
              action: 'sprint_assign',
              task_ids: tasks.map((task) => `@${task.client_ref}`),
              sprint_id: sprintId,
            },
          ],
        });
      }
      const { doc, board, result } = await show({}, { from: big });
      expect(validateSprintView(board)).toMatchObject({ valid: true });
      expect(board).toMatchObject({ truncated: true, limit: 500, totals: { all: 501 } });
      expect(result.content[0]?.text).toContain(
        "Truncated: the board lists 500 of the sprint's 501 tasks (limit 500).",
      );
      await until(() => expect(doc.querySelector('[data-kind="truncated"]')).not.toBeNull());
      expect(doc.querySelectorAll('.usb-card')).toHaveLength(500);
      expect(shownBoard(doc)[0]).toMatchObject({ status: 'not_started', count: 501 });
    } finally {
      await closeViews();
      await big.close();
    }
  }, 60_000);
});

describe('a client that does not declare MCP Apps', () => {
  it('still gets the text summary and the board data from sprint_view', async () => {
    const plain = await connectServer({ ui: false });
    try {
      await seed(plain);
      const tools = await plain.client.listTools();
      expect(tools.tools.map((item) => item.name)).toContain(T.sprintView);
      const result = await plain.callTool(T.sprintView);
      expect(result.isError).not.toBe(true);
      expect(result.content).toHaveLength(1);
      expect(result.content[0]).toMatchObject({ type: 'text' });
      expect(result.content[0]!.text).toBe(
        [
          'Sprint: Sprint 5 (Current, 2026-12-14 to 2026-12-28)',
          'Goal: A board every host can show',
          '4 tasks: Not started 1, In progress 2, Waiting 0, On hold 0, Done 1, Archived 0',
        ].join('\n'),
      );
      expect(isSprintView(result.structuredContent)).toBe(true);
    } finally {
      await plain.close();
    }
  });
});
