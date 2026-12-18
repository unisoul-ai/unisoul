/**
 * Test-only: a backend that answers every call with a promise, after a
 * macrotask, the way a networked database does. It wraps another backend and
 * runs one transaction at a time, so the engine's async paths and overlapping
 * operations are exercised against the same behaviour tests.
 */
import type { LinkQuery, MemoryBackend, RecordQuery, SprintQuery } from '../src/index.js';
import type { MemoryLink, MemoryRecord, MemoryRevision, MemorySprint } from '../src/index.js';

const later = <T>(value: () => T | Promise<T>): Promise<T> =>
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
  transactions = 0;

  constructor(private readonly inner: MemoryBackend) {}

  async transaction<T>(workspaceId: string, fn: (tx: MemoryBackend) => Promise<T>): Promise<T> {
    const run = () =>
      this.inner.transaction(workspaceId, async () => {
        this.transactions += 1;
        return fn(this);
      });
    const result = this.lock.then(run, run);
    this.lock = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  getRecord(workspaceId: string, id: string): Promise<MemoryRecord | null> {
    return later(() => this.inner.getRecord(workspaceId, id));
  }
  getRecordByNumber(workspaceId: string, number: number): Promise<MemoryRecord | null> {
    return later(() => this.inner.getRecordByNumber(workspaceId, number));
  }
  allocateRecordNumber(workspaceId: string): Promise<number> {
    return later(() => this.inner.allocateRecordNumber(workspaceId));
  }
  insertRecord(record: MemoryRecord): Promise<void> {
    return later(() => this.inner.insertRecord(record));
  }
  updateRecord(record: MemoryRecord): Promise<void> {
    return later(() => this.inner.updateRecord(record));
  }
  listRecords(workspaceId: string, query?: RecordQuery): Promise<MemoryRecord[]> {
    return later(() => this.inner.listRecords(workspaceId, query));
  }
  textSearch(workspaceId: string, query: string): Promise<Map<string, number>> {
    return later(() => this.inner.textSearch(workspaceId, query));
  }
  insertRevision(workspaceId: string, revision: MemoryRevision): Promise<void> {
    return later(() => this.inner.insertRevision(workspaceId, revision));
  }
  listRevisions(workspaceId: string, recordId: string): Promise<MemoryRevision[]> {
    return later(() => this.inner.listRevisions(workspaceId, recordId));
  }
  listRevisionAgents(
    workspaceId: string,
  ): Promise<Array<{ agentConnectionId: string; name: string }>> {
    return later(() => this.inner.listRevisionAgents(workspaceId));
  }
  insertLink(link: MemoryLink): Promise<void> {
    return later(() => this.inner.insertLink(link));
  }
  updateLink(link: MemoryLink): Promise<void> {
    return later(() => this.inner.updateLink(link));
  }
  listLinks(workspaceId: string, query?: LinkQuery): Promise<MemoryLink[]> {
    return later(() => this.inner.listLinks(workspaceId, query));
  }
  getSprint(workspaceId: string, id: string): Promise<MemorySprint | null> {
    return later(() => this.inner.getSprint(workspaceId, id));
  }
  insertSprint(sprint: MemorySprint): Promise<void> {
    return later(() => this.inner.insertSprint(sprint));
  }
  updateSprint(sprint: MemorySprint): Promise<void> {
    return later(() => this.inner.updateSprint(sprint));
  }
  listSprints(workspaceId: string, query?: SprintQuery): Promise<MemorySprint[]> {
    return later(() => this.inner.listSprints(workspaceId, query));
  }
  async close(): Promise<void> {
    await this.inner.close?.();
  }
}
