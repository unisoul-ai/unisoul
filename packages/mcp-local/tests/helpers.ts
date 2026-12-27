import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { FetchLike } from '@unisoul-ai/directory-client';
import { PersonaLibrary } from '@unisoul-ai/engine';
import type { Fetcher } from '@unisoul-ai/tools';
import {
  createLocalMcpServer,
  serveStreams,
  type DirectoryConfig,
  type Env,
} from '../src/index.js';

export const ANDI_FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'persona-spec',
  'fixtures',
  'andi-seo-aeo-cmo',
);
export const ANDI = 'andi-seo-aeo-cmo';

export interface RpcReply {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface ToolReply {
  isError: boolean;
  // Tool payloads are JSON whose shape differs per tool; tests read them loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

export interface Session {
  home: string;
  library: PersonaLibrary;
  /** Write one raw line to the server's stdin and read the next line from its stdout. */
  raw(line: string): Promise<unknown>;
  request(method: string, params?: unknown): Promise<RpcReply>;
  notify(method: string, params?: unknown): void;
  call(name: string, args?: Record<string, unknown>): Promise<ToolReply>;
  close(): Promise<void>;
}

/** Run the server in-process over a pair of streams, as an MCP host would over stdio. */
export async function startSession(
  options: {
    env?: Env;
    fetch?: FetchLike;
    toolFetcher?: Fetcher;
    home?: string;
    directory?: DirectoryConfig;
  } = {},
): Promise<Session> {
  const home = options.home ?? (await mkdtemp(join(tmpdir(), 'unisoul-mcp-')));
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const server = createLocalMcpServer({
    env: { UNISOUL_HOME: home, ...options.env },
    ...(options.directory ? { config: { home, directory: options.directory } } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.toolFetcher ? { toolFetcher: options.toolFetcher } : {}),
  });
  const done = serveStreams(server, stdin, stdout);

  const waiting: Array<(value: unknown) => void> = [];
  const ready: unknown[] = [];
  let buffer = '';
  stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const message: unknown = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      const next = waiting.shift();
      if (next) {
        next(message);
      } else {
        ready.push(message);
      }
      newline = buffer.indexOf('\n');
    }
  });
  const nextMessage = () =>
    new Promise<unknown>((resolve) => {
      if (ready.length > 0) {
        resolve(ready.shift());
      } else {
        waiting.push(resolve);
      }
    });

  let nextId = 1;
  const session: Session = {
    home,
    library: new PersonaLibrary({ root: home }),
    async raw(line) {
      stdin.write(`${line}\n`);
      return nextMessage();
    },
    async request(method, params) {
      const id = nextId++;
      const reply = (await session.raw(
        JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) }),
      )) as RpcReply;
      if (reply.id !== id) {
        throw new Error(`Expected reply ${id}, got ${String(reply.id)}`);
      }
      return reply;
    },
    notify(method, params) {
      stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })}\n`,
      );
    },
    async call(name, args = {}) {
      const reply = await session.request('tools/call', { name, arguments: args });
      if (!reply.result) {
        throw new Error(`tools/call ${name} failed: ${reply.error?.message}`);
      }
      const content = reply.result.content as Array<{ type: string; text: string }>;
      return {
        isError: reply.result.isError === true,
        data: JSON.parse(content[0]?.text ?? 'null'),
      };
    },
    async close() {
      stdin.end();
      await done;
      await server.close();
    },
  };
  return session;
}

export function entryMarkdown(id: string, body: string, extra = ''): string {
  return `---
knowledge_spec: "0.1"
id: ${id}
title: Demand check first
type: heuristic
category: content
summary: Check demand before writing a new page.
status: untested
confidence: low
created: 2026-12-02
updated: 2026-12-02
version: 1
visibility: private
${extra}---

# Demand check first

## Claim

${body}
`;
}
