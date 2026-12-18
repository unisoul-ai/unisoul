import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLAUDE_CODE_ROUTINE_FIRE_PREFIX,
  HandoffService,
  InMemoryHandoffStore,
  InMemorySecretStore,
  SqliteHandoffStore,
  type FetchLike,
  type HandoffServiceOptions,
  type HandoffStore,
  type SecretStore,
} from '../src/index.js';

export const ROUTINE_URL = `${CLAUDE_CODE_ROUTINE_FIRE_PREFIX}trig_01TestOnly/fire`;
export const ROUTINE_TOKEN = 'routine-token-for-tests-only';

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'unisoul-handoff-'));
}

export const STORES: { name: string; make: () => HandoffStore }[] = [
  { name: 'in-memory', make: () => new InMemoryHandoffStore() },
  { name: 'sqlite', make: () => new SqliteHandoffStore({ path: join(tempDir(), 'handoff.db') }) },
];

export interface Received {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

export type Handler = (request: Received, response: ServerResponse) => void;

/** A local HTTP server. No real network is used anywhere in these tests. */
export async function mockServer(handler: Handler) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      const request = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body };
      received.push(request);
      handler(request, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  /** Sends requests for the pinned routine host to this server instead, with the real fetch. */
  const routineFetch: FetchLike = (url, init) =>
    fetch(
      url.startsWith(CLAUDE_CODE_ROUTINE_FIRE_PREFIX)
        ? `${origin}/routine/${url.slice(CLAUDE_CODE_ROUTINE_FIRE_PREFIX.length)}`
        : url,
      init,
    );
  return {
    origin,
    received,
    routineFetch,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

export function routineAccepted(res: ServerResponse) {
  json(res, 200, {
    type: 'routine_fire',
    claude_code_session_id: 'session_01',
    claude_code_session_url: 'https://claude.ai/code/session_01',
  });
}

export async function setup(
  options: {
    store?: HandoffStore;
    secrets?: SecretStore;
    fetchImpl?: FetchLike;
    now?: () => Date;
    extra?: Partial<HandoffServiceOptions>;
  } = {},
) {
  const store = options.store ?? new InMemoryHandoffStore();
  const secrets = options.secrets ?? new InMemorySecretStore();
  const logs: string[] = [];
  const service = new HandoffService({
    store,
    secrets,
    log: (line) => logs.push(line),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.now ? { now: options.now } : {}),
    fireTimeoutMs: 500,
    webhookTimeoutMs: 500,
    ...options.extra,
  });
  const { target } = await service.addTarget({
    agentConnectionId: 'routine-runner',
    provider: 'claude_code_routine',
    fireUrl: ROUTINE_URL,
    token: ROUTINE_TOKEN,
  });
  await service.grant(target.id, 'orchestrator');
  return { store, secrets, service, target, logs };
}

/** A store that behaves like `inner` except for the methods given. */
export function overrideStore(inner: HandoffStore, overrides: Partial<HandoffStore>): HandoffStore {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop in overrides) return overrides[prop as keyof HandoffStore];
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
    has(target, prop) {
      return prop in overrides || Reflect.has(target, prop);
    },
  });
}
