import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import {
  InMemoryBackend,
  LocalMemoryStore,
  MemoryError,
  SqliteBackend,
  type LocalMemoryStoreOptions,
  type MemoryActor,
  type MemoryBackend,
  type MemoryChange,
  type MemoryRecordType,
  type MemoryStore,
} from '../src/index.js';

export const WS_A = '11111111-1111-4111-8111-111111111111';
export const WS_B = '22222222-2222-4222-8222-222222222222';
export const AGENT_A = '33333333-3333-4333-8333-333333333333';
export const AGENT_B = '44444444-4444-4444-8444-444444444444';

export interface BackendKind {
  name: string;
  make(): MemoryBackend;
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'unisoul-memory-'));
}

/** Every local backend, so each behaviour test runs against all of them. */
export const BACKENDS: BackendKind[] = [
  { name: 'in-memory', make: () => new InMemoryBackend() },
  { name: 'sqlite :memory:', make: () => new SqliteBackend(':memory:') },
  { name: 'sqlite file', make: () => new SqliteBackend(join(tempDir(), 'memory.db')) },
];

export interface Fixture {
  workspaceId: string;
  actor: MemoryActor;
}

export const fixtureA: Fixture = {
  workspaceId: WS_A,
  actor: { agentConnectionId: AGENT_A, name: 'Claude a', client: 'Claude Code' },
};
export const fixtureB: Fixture = {
  workspaceId: WS_B,
  actor: { agentConnectionId: AGENT_B, name: 'Claude b', client: 'Claude Code' },
};

export interface Harness {
  backend: MemoryBackend;
  store: MemoryStore;
  commit(fixture: Fixture, change: MemoryChange): ReturnType<MemoryStore['commitChange']>;
  make(
    fixture: Fixture,
    type: MemoryRecordType,
    title: string,
    extra?: Partial<Extract<MemoryChange, { kind: 'create' }>>,
  ): Promise<Awaited<ReturnType<MemoryStore['commitChange']>>['record']>;
  counts(workspaceId: string): { records: number; revisions: number; links: number };
}

export function harness(backend: MemoryBackend, options: LocalMemoryStoreOptions = {}): Harness {
  const store = new LocalMemoryStore(backend, options);
  const commit: Harness['commit'] = (fixture, change) =>
    store.commitChange({ workspaceId: fixture.workspaceId, actor: fixture.actor, change });
  return {
    backend,
    store,
    commit,
    async make(fixture, type, title, extra = {}) {
      return (await commit(fixture, { kind: 'create', type, title, ...extra })).record;
    },
    counts(workspaceId) {
      const records = backend.listRecords(workspaceId, { includeArchived: true });
      return {
        records: records.length,
        revisions: records.reduce(
          (sum, record) => sum + backend.listRevisions(workspaceId, record.id).length,
          0,
        ),
        links: backend.listLinks(workspaceId, { activeOnly: false }).length,
      };
    },
  };
}

export async function expectMemoryError(
  promise: Promise<unknown>,
  code: string,
): Promise<MemoryError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(MemoryError);
    expect((error as MemoryError).code).toBe(code);
    return error as MemoryError;
  }
  throw new Error(`expected MemoryError ${code}`);
}

/** A clock tests can set. Each read advances one millisecond so writes stay ordered. */
export function testClock(start = '2026-12-01T00:00:00.000Z') {
  let current = Date.parse(start);
  return {
    now: () => new Date(current++),
    set(iso: string) {
      current = Date.parse(iso);
    },
  };
}
