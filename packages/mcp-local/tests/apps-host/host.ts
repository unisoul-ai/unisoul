/**
 * A test MCP Apps host. It starts the local server as a child process on
 * stdio, connects an MCP client to it, and shows the sprint board View in a
 * jsdom frame behind the host side of `@modelcontextprotocol/ext-apps`
 * (`AppBridge` over `PostMessageTransport`).
 *
 * jsdom is not a browser. This file fills three gaps, and nothing else:
 *
 * - jsdom does not run `<script type="module">`, so the frame evaluates the
 *   View's one inline script as written. How a browser loads a module script
 *   is not covered.
 * - jsdom's `postMessage` sets no `event.source`, which both ends check, so
 *   messages are delivered with the source a browser would set. They are
 *   copied with `structuredClone` on the way, as a browser copies them.
 * - jsdom has no layout and no `ResizeObserver`, so the frame gets a
 *   `ResizeObserver` the test fires and a document size the test sets.
 *
 * The sandbox, the CSP a host applies and real CSS are not covered either.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  AppBridge,
  PostMessageTransport,
  type McpUiHostCapabilities,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps/app-bridge';
import { MCP_APPS_EXTENSION_ID } from '../../src/index.js';

export const VIEW_MIME_TYPE = 'text/html;profile=mcp-app';
export const HOST_INFO = { name: 'unisoul-test-host', version: '0.0.0' };

/** A tool result as the MCP client returns it. */
export interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

export interface ServerConnection {
  client: Client;
  home: string;
  /** What the server wrote to stderr. */
  stderr(): string;
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

const SERVER_ENTRY = pathToFileURL(join(import.meta.dirname, '../../dist/index.js')).href;

/**
 * Start the built server (`dist`) as a child process on stdio and connect a
 * client to it. `ui: false` is a client that does not declare MCP Apps.
 */
export async function connectServer(
  options: { ui?: boolean; env?: Record<string, string> } = {},
): Promise<ServerConnection> {
  const home = await mkdtemp(join(tmpdir(), 'unisoul-apps-host-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      '--input-type=module',
      '--eval',
      `import { runStdioServer } from ${JSON.stringify(SERVER_ENTRY)}; await runStdioServer();`,
    ],
    // Only what is listed here reaches the server: no directory, no network.
    env: {
      PATH: process.env.PATH ?? '',
      UNISOUL_HOME: home,
      UNISOUL_DIRECTORY_FIXTURES: '1',
      ...options.env,
    },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  const client = new Client(HOST_INFO, {
    capabilities:
      options.ui === false
        ? {}
        : { extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [VIEW_MIME_TYPE] } } },
  });
  await client.connect(transport);
  return {
    client,
    home,
    stderr: () => stderr,
    callTool: async (name, args = {}) =>
      (await client.callTool({ name, arguments: args })) as ToolResult,
    async close() {
      await client.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}

/** Wait until `check` stops throwing, and return what it returns. */
export async function until<T>(check: () => T, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
}

type FrameWindow = Window & typeof globalThis;

export interface MountOptions {
  /** The View document, as `resources/read` returned it. */
  html: string;
  /** The server connection the host proxies to, or null for a host that proxies nothing. */
  client: Client | null;
  capabilities: McpUiHostCapabilities;
  context?: McpUiHostContext;
  /** The size the frame reports for its document. */
  size?: { width: number; height: number };
}

export interface MountedView {
  bridge: AppBridge;
  window: FrameWindow;
  document: Document;
  /** Resolves when the View has finished the `ui/initialize` handshake. */
  initialized: Promise<void>;
  /** Sizes the View reported with `ui/notifications/size-changed`. */
  sizes: Array<{ width?: number; height?: number }>;
  /** URLs the View asked the host to open. */
  openedLinks: string[];
  /** `tools/call` requests the View sent through the host. */
  toolCalls: Array<{ name: string; arguments?: Record<string, unknown> }>;
  /** Network APIs the View touched. Stays empty. */
  network: string[];
  /** Errors the View logged or threw. */
  errors: unknown[][];
  /** Set the document size and fire the frame's ResizeObserver, as a layout change would. */
  resize(size: { width: number; height: number }): void;
  click(element: Element): void;
  close(): Promise<void>;
}

/** Load the View into a frame and connect a host bridge to it. One View at a time. */
export async function mountView(options: MountOptions): Promise<MountedView> {
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  const frame = iframe.contentWindow as FrameWindow;

  const errors: unknown[][] = [];
  const network: string[] = [];
  const size = { ...(options.size ?? { width: 800, height: 600 }) };
  const observers = new Set<() => void>();
  const toolCalls: MountedView['toolCalls'] = [];

  // View to host. jsdom fires the event on the host window with no source.
  const fromView = (event: MessageEvent): void => {
    if (event.source !== null || (event.data as { jsonrpc?: unknown } | null)?.jsonrpc !== '2.0') {
      return;
    }
    event.stopImmediatePropagation();
    const message = event.data as { method?: unknown; params?: unknown };
    if (message.method === 'tools/call') {
      const { name, arguments: args } = message.params as MountedView['toolCalls'][number];
      toolCalls.push(structuredClone({ name, arguments: args }));
    }
    window.dispatchEvent(
      new MessageEvent('message', { data: structuredClone(event.data), source: frame }),
    );
  };
  window.addEventListener('message', fromView);

  // Host to View: the event a browser would fire in the frame.
  const toView = {
    postMessage(data: unknown): void {
      const copy = structuredClone(data);
      setTimeout(() => {
        if (!iframe.isConnected) return;
        frame.dispatchEvent(
          new frame.MessageEvent('message', { data: copy, source: frame.parent }),
        );
      }, 0);
    },
  } as unknown as Window;

  const bridge = new AppBridge(options.client, HOST_INFO, options.capabilities, {
    hostContext: options.context ?? {},
  });
  const sizes: MountedView['sizes'] = [];
  const openedLinks: string[] = [];
  bridge.onsizechange = (params) => sizes.push(params);
  bridge.onopenlink = async ({ url }) => {
    openedLinks.push(url);
    return {};
  };
  const initialized = new Promise<void>((resolve) => {
    bridge.oninitialized = () => resolve();
  });
  await bridge.connect(new PostMessageTransport(toView, frame));

  frame.document.open();
  frame.document.write(options.html);
  frame.document.close();

  const scripts = [...frame.document.querySelectorAll('script')];
  if (scripts.length !== 1 || scripts[0]!.hasAttribute('src')) {
    throw new Error('The View should hold exactly one inline script.');
  }

  frame.console.debug = () => undefined;
  frame.console.error = (...args: unknown[]) => void errors.push(args);
  frame.addEventListener('error', (event) => void errors.push([event.error ?? event.message]));
  frame.addEventListener('unhandledrejection', (event) => void errors.push([event.reason]));

  // The View should use none of these. Each use is noted and refused.
  const refuse = (name: string) =>
    function refused(): never {
      network.push(name);
      throw new Error(`The View used ${name}.`);
    };
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker']) {
    Object.defineProperty(frame, name, { configurable: true, value: refuse(name) });
  }
  Object.defineProperty(frame.navigator, 'sendBeacon', { value: refuse('sendBeacon') });

  // Layout, which jsdom does not have.
  Object.defineProperty(frame, 'innerWidth', { configurable: true, get: () => size.width });
  frame.document.documentElement.getBoundingClientRect = () =>
    new frame.DOMRect(0, 0, size.width, size.height);
  Object.defineProperty(frame, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(private readonly callback: () => void) {}
      observe(): void {
        observers.add(this.callback);
      }
      unobserve(): void {}
      disconnect(): void {
        observers.delete(this.callback);
      }
    },
  });

  (frame as unknown as { eval(code: string): void }).eval(scripts[0]!.textContent ?? '');

  return {
    bridge,
    window: frame,
    document: frame.document,
    initialized,
    sizes,
    openedLinks,
    toolCalls,
    network,
    errors,
    resize(next) {
      Object.assign(size, next);
      for (const callback of observers) callback();
    },
    click(element) {
      element.dispatchEvent(new frame.MouseEvent('click', { bubbles: true, cancelable: true }));
    },
    async close() {
      await bridge.close();
      window.removeEventListener('message', fromView);
      iframe.remove();
    },
  };
}
