// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SprintBoardApp } from '../src/adapters/mcp-app/app.js';
import {
  SPRINT_BOARD_VIEW_MESSAGES,
  SprintBoardController,
  type SprintBoardBridge,
  type ToolResultLike,
} from '../src/adapters/mcp-app/controller.js';
import { toSprintView } from '../src/index.js';
import { expectNoAxeViolations } from './axe.js';
import { board, fullView } from './fixtures.js';

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
  document.body.removeAttribute('style');
});

type Context = NonNullable<ReturnType<SprintBoardBridge['getHostContext']>>;
type Capabilities = NonNullable<ReturnType<SprintBoardBridge['getHostCapabilities']>>;

interface FakeHost {
  bridge: SprintBoardBridge;
  callServerTool: ReturnType<typeof vi.fn>;
  openLink: ReturnType<typeof vi.fn>;
}

/** A stand-in for the ext-apps `App`: the host side is driven by the test. */
function fakeHost(
  options: {
    context?: Context;
    capabilities?: Capabilities;
    connect?: () => Promise<void>;
    callServerTool?: (params: unknown) => Promise<ToolResultLike>;
  } = {},
): FakeHost {
  const callServerTool = vi.fn(options.callServerTool ?? (async () => ({})));
  const openLink = vi.fn(async () => ({}));
  const bridge = {
    connect: options.connect ?? (async () => undefined),
    getHostContext: () => options.context,
    getHostCapabilities: () => options.capabilities ?? { serverTools: {}, openLinks: {} },
    callServerTool,
    openLink,
    ontoolinput: undefined,
    ontoolresult: undefined,
    ontoolcancelled: undefined,
    onhostcontextchanged: undefined,
  } as unknown as SprintBoardBridge;
  return { bridge, callServerTool, openLink };
}

const TOOL = { name: 'sprint_view', inputSchema: { type: 'object' as const } };
const CONTEXT: Context = {
  toolInfo: { tool: TOOL },
  theme: 'dark',
  locale: 'en-GB',
  timeZone: 'UTC',
};
const result = (structuredContent: unknown): ToolResultLike => ({
  content: [{ type: 'text', text: 'Sprint 1: 4 tasks.' }],
  structuredContent,
});

async function start(host: FakeHost): Promise<SprintBoardController> {
  const controller = new SprintBoardController(host.bridge);
  render(<SprintBoardApp controller={controller} />);
  await act(() => controller.start());
  return controller;
}

const send = (host: FakeHost, value: ToolResultLike) =>
  act(() => host.bridge.ontoolresult?.(value as never));

describe('sprint board View', () => {
  it('waits for the tool result, then renders the board in a main landmark', async () => {
    const host = fakeHost({ context: CONTEXT });
    await start(host);
    expect(screen.getByRole('status').textContent).toBe('Loading the sprint board…');
    send(host, result(fullView()));
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Sprint 1' })).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(6);
    expect(screen.getByText('21 Dec 2026, 04:00 UTC')).toBeTruthy();
  });

  it('registers its handlers before it connects, so no notification is missed', async () => {
    const host = fakeHost({
      connect: async () => {
        expect(host.bridge.ontoolinput).toBeTypeOf('function');
        expect(host.bridge.ontoolresult).toBeTypeOf('function');
        expect(host.bridge.onhostcontextchanged).toBeTypeOf('function');
      },
    });
    await start(host);
    expect.assertions(3);
  });

  it.each<[string, ToolResultLike]>([
    ['no structuredContent', { content: [{ type: 'text', text: 'Sprint 1' }] }],
    ['structuredContent that is not a SprintView', result({ sprint: 'Sprint 1' })],
    ['a SprintView of another version', result({ ...fullView(), schemaVersion: 2 })],
    ['a SprintView with a broken column', result({ ...fullView(), columns: [{ status: 'x' }] })],
  ])('shows the error state for %s', async (_name, value) => {
    const host = fakeHost({ context: CONTEXT });
    await start(host);
    send(host, value);
    expect(screen.getByRole('alert').textContent).toContain(SPRINT_BOARD_VIEW_MESSAGES.malformed);
    expect(screen.queryByRole('group', { name: 'Board columns' })).toBeNull();
  });

  it('shows the tool error as text when the tool failed', async () => {
    const host = fakeHost({ context: CONTEXT });
    await start(host);
    send(host, { isError: true, content: [{ type: 'text', text: '<b>Sprint is private</b>' }] });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('<b>Sprint is private</b>');
    expect(alert.querySelector('b')).toBeNull();
  });

  it('shows the error state when the host cannot be reached', async () => {
    const host = fakeHost({ connect: () => Promise.reject(new Error('no host')) });
    await start(host);
    expect(screen.getByRole('alert').textContent).toContain(SPRINT_BOARD_VIEW_MESSAGES.connect);
  });

  it('shows the error state when the tool call is cancelled', async () => {
    const host = fakeHost({ context: CONTEXT });
    await start(host);
    act(() => host.bridge.ontoolcancelled?.({ reason: 'user action' }));
    expect(screen.getByRole('alert').textContent).toContain(SPRINT_BOARD_VIEW_MESSAGES.cancelled);
  });

  describe('refresh', () => {
    const next = toSprintView(board({ sprint: { ...board().sprint, name: 'Sprint 1 (later)' } }), {
      asOf: new Date(),
    });

    it('calls the same tool again with the same arguments and shows the new board', async () => {
      const host = fakeHost({ context: CONTEXT, callServerTool: async () => result(next) });
      await start(host);
      act(() => host.bridge.ontoolinput?.({ arguments: { sprint: 'active', project_id: 'UVE' } }));
      send(host, result(fullView()));
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(host.callServerTool).toHaveBeenCalledWith({
        name: 'sprint_view',
        arguments: { sprint: 'active', project_id: 'UVE' },
      });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Sprint 1 (later)' }),
      ).toBeTruthy();
      expect(screen.queryByText('This board may be out of date.')).toBeNull();
    });

    it('only ever calls the tool it was opened by', async () => {
      const host = fakeHost({ context: CONTEXT, callServerTool: async () => result(next) });
      const controller = await start(host);
      send(host, result(fullView()));
      await act(() => controller.refresh());
      expect(
        host.callServerTool.mock.calls.map(([params]) => (params as { name: string }).name),
      ).toEqual(['sprint_view']);
    });

    it('keeps the last board and marks it out of date when the call fails', async () => {
      const host = fakeHost({
        context: CONTEXT,
        callServerTool: () => Promise.reject(new Error('offline')),
      });
      await start(host);
      send(host, result(fullView()));
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        SPRINT_BOARD_VIEW_MESSAGES.refresh,
      );
      expect(screen.getByRole('heading', { level: 1, name: 'Sprint 1' })).toBeTruthy();
      expect(screen.getByText('This board may be out of date.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    });

    it('keeps the last board when the new result is malformed', async () => {
      const host = fakeHost({ context: CONTEXT, callServerTool: async () => result({}) });
      await start(host);
      send(host, result(fullView()));
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        SPRINT_BOARD_VIEW_MESSAGES.malformed,
      );
      expect(screen.getByRole('group', { name: 'Board columns' })).toBeTruthy();
    });

    it('is not offered when the host cannot call server tools', async () => {
      const host = fakeHost({ context: CONTEXT, capabilities: {} });
      await start(host);
      send(host, result(fullView()));
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('is not offered when the host does not say which tool opened the View', async () => {
      const host = fakeHost({ context: { theme: 'light' } });
      await start(host);
      send(host, result(fullView()));
      expect(screen.queryByRole('button')).toBeNull();
    });
  });

  describe('host context', () => {
    it('applies the host theme and style variables to the document', async () => {
      const host = fakeHost({
        context: {
          ...CONTEXT,
          styles: { variables: { '--color-background-primary': '#101014' } as never },
        },
      });
      const { container } = render(<div />);
      await start(host);
      send(host, result(fullView()));
      const root = document.documentElement;
      expect(root.getAttribute('data-theme')).toBe('dark');
      expect(root.style.colorScheme).toBe('dark');
      expect(root.style.getPropertyValue('--color-background-primary')).toBe('#101014');
      expect(document.querySelector('.usb')?.getAttribute('data-theme')).toBe('dark');
      expect(container).toBeTruthy();
    });

    it('follows a theme, locale and time zone change', async () => {
      const host = fakeHost({ context: CONTEXT });
      await start(host);
      send(host, result(fullView()));
      act(() => host.bridge.onhostcontextchanged?.({ theme: 'light' }));
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(document.querySelector('.usb')?.getAttribute('data-theme')).toBe('light');
      // A partial update leaves the rest as it was.
      expect(screen.getByText('21 Dec 2026, 04:00 UTC')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
      act(() => host.bridge.onhostcontextchanged?.({ timeZone: 'Australia/Sydney' }));
      expect(screen.getByText(/21 Dec 2026, 15:00/)).toBeTruthy();
    });

    it('keeps clear of the safe area insets', async () => {
      const host = fakeHost({
        context: { ...CONTEXT, safeAreaInsets: { top: 4, right: 8, bottom: 12, left: 16 } },
      });
      await start(host);
      expect(document.body.style.padding).toBe('4px 8px 12px 16px');
    });
  });

  describe('links', () => {
    it('asks the host to open a task link', async () => {
      const host = fakeHost({ context: CONTEXT });
      await start(host);
      send(host, result(fullView()));
      fireEvent.click(screen.getByRole('link', { name: 'Task 1' }));
      expect(host.openLink).toHaveBeenCalledWith({ url: 'https://example.com/tasks/1' });
    });

    it('leaves the link to the browser when the host does not open links', async () => {
      const host = fakeHost({ context: CONTEXT, capabilities: { serverTools: {} } });
      await start(host);
      send(host, result(fullView()));
      const followed = fireEvent.click(screen.getByRole('link', { name: 'Task 1' }));
      expect(followed).toBe(true);
      expect(host.openLink).not.toHaveBeenCalled();
    });
  });

  it('never writes: the only server call it can make is the tool it was opened by', async () => {
    const host = fakeHost({ context: CONTEXT });
    await start(host);
    send(host, result(fullView()));
    expect(host.callServerTool).not.toHaveBeenCalled();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Refresh']);
    expect(
      document.querySelectorAll('input, textarea, select, form, [contenteditable]'),
    ).toHaveLength(0);
  });

  it('has no axe violations as a whole page', async () => {
    const host = fakeHost({ context: CONTEXT });
    await start(host);
    send(host, result(fullView()));
    await expectNoAxeViolations(document.body);
  });
});
