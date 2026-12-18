/**
 * Test-only: a backend that answers every call with a promise, after a
 * macrotask, the way a networked database does. It wraps another backend and
 * runs one transaction at a time, so the engine's async paths and overlapping
 * operations are exercised against the same behaviour tests.
 *
 * Inside a transaction the engine must use the handle it was given: a call on
 * the root backend from inside the transaction's async context throws, the way
 * a second database connection would not see (or would deadlock on) the open
 * transaction.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { LinkQuery, MemoryBackend, RecordQuery, SprintQuery } from '../src/index.js';
import type { MemoryLink, MemoryRecord, MemoryRevision, MemorySprint } from '../src/index.js';

const delayed = <T>(value: () => T | Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    setImmediate(() => {
      try {
        resolve(value());
      } catch (error) {
        reject(error as Error);
      }
    });
  });

export class AsyncTestBackend implements MemoryBackend {
  readonly concurrency = 'concurrent' as const;
  private lock: Promise<unknown> = Promise.resolve();
  private readonly open = new AsyncLocalStorage<true>();
  transactions = 0;

  constructor(
    private readonly inner: MemoryBackend,
    private readonly isHandle = false,
    private readonly root?: AsyncTestBackend,
  ) {}

  async transaction<T>(workspaceId: string, fn: (tx: MemoryBackend) => Promise<T>): Promise<T> {
    if (this.isHandle) {
      return fn(this);
    }
    const handle = new AsyncTestBackend(this.inner, true, this);
    const run = () =>
      this.inner.transaction(workspaceId, async () => {
        this.transactions += 1;
        return this.open.run(true, () => fn(handle));
      });
    const result = this.lock.then(run, run);
    this.lock = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  getRecord(workspaceId: string, id: string): Promise<MemoryRecord | null> {
    return this.later(() => this.inner.getRecord(workspaceId, id));
  }
  getRecordByNumber(workspaceId: string, number: number): Promise<MemoryRecord | null> {
    return this.later(() => this.inner.getRecordByNumber(workspaceId, number));
  }
  allocateRecordNumber(workspaceId: string): Promise<number> {
    return this.later(() => this.inner.allocateRecordNumber(workspaceId));
  }
  insertRecord(record: MemoryRecord): Promise<void> {
    return this.later(() => this.inner.insertRecord(record));
  }
  updateRecord(record: MemoryRecord): Promise<void> {
    return this.later(() => this.inner.updateRecord(record));
  }
  listRecords(workspaceId: string, query?: RecordQuery): Promise<MemoryRecord[]> {
    return this.later(() => this.inner.listRecords(workspaceId, query));
  }
  textSearch(workspaceId: string, query: string): Promise<Map<string, number>> {
    return this.later(() => this.inner.textSearch(workspaceId, query));
  }
  insertRevision(workspaceId: string, revision: MemoryRevision): Promise<void> {
    return this.later(() => this.inner.insertRevision(workspaceId, revision));
  }
  listRevisions(workspaceId: string, recordId: string): Promise<MemoryRevision[]> {
    return this.later(() => this.inner.listRevisions(workspaceId, recordId));
  }
  listRevisionAgents(
    workspaceId: string,
  ): Promise<Array<{ agentConnectionId: string; name: string }>> {
    return this.later(() => this.inner.listRevisionAgents(workspaceId));
  }
  insertLink(link: MemoryLink): Promise<void> {
    return this.later(() => this.inner.insertLink(link));
  }
  updateLink(link: MemoryLink): Promise<void> {
    return this.later(() => this.inner.updateLink(link));
  }
  listLinks(workspaceId: string, query?: LinkQuery): Promise<MemoryLink[]> {
    return this.later(() => this.inner.listLinks(workspaceId, query));
  }
  getSprint(workspaceId: string, id: string): Promise<MemorySprint | null> {
    return this.later(() => this.inner.getSprint(workspaceId, id));
  }
  insertSprint(sprint: MemorySprint): Promise<void> {
    return this.later(() => this.inner.insertSprint(sprint));
  }
  updateSprint(sprint: MemorySprint): Promise<void> {
    return this.later(() => this.inner.updateSprint(sprint));
  }
  listSprints(workspaceId: string, query?: SprintQuery): Promise<MemorySprint[]> {
    return this.later(() => this.inner.listSprints(workspaceId, query));
  }
  private later<T>(value: () => T | Promise<T>): Promise<T> {
    const owner = this.root ?? this;
    if (!this.isHandle && owner.open.getStore()) {
      return Promise.reject(
        new Error('Called the root backend inside a transaction; use the transaction handle.'),
      );
    }
    return delayed(value);
  }

  async close(): Promise<void> {
    await this.inner.close?.();
  }
}
