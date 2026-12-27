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
import {
  compareRecordSortKeys,
  memoryRecordNames,
  recordFilterPredicate,
  recordSortKey,
  type LinkQuery,
  type MemoryAssigneeUsage,
  type MemoryBackend,
  type MemoryRecordSummary,
  type RecordFind,
  type RecordQuery,
  type SprintQuery,
} from '../src/index.js';
import { isFinishedTaskStatus } from '../src/sprints.js';
import type {
  FileCitation,
  FileCitationQuery,
  FileFind,
  WorkspaceFile,
  WorkspaceFileArchive,
  MemoryHub,
  MemoryLink,
  MemoryRecord,
  MemoryRevision,
  MemorySprint,
} from '../src/index.js';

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

  // Optional queries, done the slow way over the inner backend, so the
  // engine's paths that use them run in every behaviour test.
  findRecords(workspaceId: string, find: RecordFind): Promise<MemoryRecord[]> {
    return this.later(async () => {
      const { filter } = find;
      const children =
        filter.parentId === undefined
          ? null
          : new Set(
              (
                await this.inner.listLinks(workspaceId, {
                  fromId: filter.parentId,
                  linkType: 'contains',
                })
              ).map((link) => link.toId),
            );
      const matches = recordFilterPredicate(filter, children);
      const after = find.after;
      return (await this.inner.listRecords(workspaceId, { includeArchived: true }))
        .filter(matches)
        .filter(
          (record) => !after || compareRecordSortKeys(find.sort, recordSortKey(record), after) > 0,
        )
        .sort((left, right) =>
          compareRecordSortKeys(find.sort, recordSortKey(left), recordSortKey(right)),
        )
        .slice(0, find.limit);
    });
  }
  summarizeRecords(
    workspaceId: string,
    options: { includeArchived: boolean },
  ): Promise<MemoryRecordSummary> {
    return this.later(async () => {
      const records = await this.inner.listRecords(workspaceId, options);
      const counts: MemoryRecordSummary['counts'] = [];
      for (const record of records) {
        const row = counts.find(
          (item) => item.type === record.type && item.status === record.status,
        );
        if (row) row.count += 1;
        else counts.push({ type: record.type, status: record.status, count: 1 });
      }
      const taskIds = new Set(records.filter((r) => r.type === 'task').map((r) => r.id));
      const links = await this.inner.listLinks(workspaceId, { linkType: 'contains' });
      return {
        counts,
        projects: records
          .filter((record) => record.type === 'project')
          .map((project) => ({
            id: project.id,
            title: project.title,
            status: project.status,
            archived: project.archivedAt !== null,
            taskCount: links.filter((link) => link.fromId === project.id && taskIds.has(link.toId))
              .length,
          })),
      };
    });
  }
  listAssigneeUsage(workspaceId: string): Promise<MemoryAssigneeUsage[]> {
    return this.later(async () => {
      const rows: MemoryAssigneeUsage[] = [];
      const projects = new Map<string, MemoryRecord>();
      for (const project of await this.inner.listRecords(workspaceId, {
        type: 'project',
        includeArchived: true,
      })) {
        for (const link of await this.inner.listLinks(workspaceId, {
          fromId: project.id,
          linkType: 'contains',
        })) {
          projects.set(link.toId, project);
        }
      }
      for (const task of await this.inner.listRecords(workspaceId, { type: 'task' })) {
        const name = task.fields.assignee;
        if (typeof name !== 'string' || !name) continue;
        const kind = task.assigneeUserId
          ? 'member'
          : task.assigneeAgentConnectionId
            ? 'agent'
            : 'text';
        const id = task.assigneeUserId ?? task.assigneeAgentConnectionId ?? undefined;
        let row = rows.find((item) =>
          id
            ? item.kind === kind && item.id === id
            : item.kind === 'text' && item.name.toLowerCase() === name.toLowerCase(),
        );
        if (!row) {
          row = id ? { kind, id, name, openTaskCount: 0 } : { kind, name, openTaskCount: 0 };
          rows.push(row);
        }
        if (!isFinishedTaskStatus(task.status, projects.get(task.id))) row.openTaskCount += 1;
      }
      return rows;
    });
  }

  findRecordsByName(workspaceId: string, names: readonly string[]): Promise<MemoryRecord[]> {
    return this.later(async () =>
      (await this.inner.listRecords(workspaceId, { includeArchived: true })).filter((record) =>
        memoryRecordNames(record).some((name) => names.includes(name)),
      ),
    );
  }

  getHub(workspaceId: string, recordId: string): Promise<MemoryHub | null> {
    return this.later(() => this.inner.getHub!(workspaceId, recordId));
  }
  upsertHub(hub: MemoryHub): Promise<void> {
    return this.later(() => this.inner.upsertHub!(hub));
  }
  deleteHub(workspaceId: string, recordId: string): Promise<void> {
    return this.later(() => this.inner.deleteHub!(workspaceId, recordId));
  }
  listHubs(workspaceId: string): Promise<MemoryHub[]> {
    return this.later(() => this.inner.listHubs!(workspaceId));
  }

  getFile(workspaceId: string, id: string): Promise<WorkspaceFile | null> {
    return this.later(() => this.inner.getFile!(workspaceId, id));
  }
  getFileByHash(workspaceId: string, sha256: string): Promise<WorkspaceFile | null> {
    return this.later(() => this.inner.getFileByHash!(workspaceId, sha256));
  }
  getExternalFileByUrl(workspaceId: string, url: string): Promise<WorkspaceFile | null> {
    return this.later(() => this.inner.getExternalFileByUrl!(workspaceId, url));
  }
  insertFile(file: WorkspaceFile): Promise<void> {
    return this.later(() => this.inner.insertFile!(file));
  }
  setFileArchive(workspaceId: string, id: string, archive: WorkspaceFileArchive): Promise<void> {
    return this.later(() => this.inner.setFileArchive!(workspaceId, id, archive));
  }
  findFiles(workspaceId: string, find: FileFind): Promise<WorkspaceFile[]> {
    return this.later(() => this.inner.findFiles!(workspaceId, find));
  }
  insertFileCitation(citation: FileCitation): Promise<void> {
    return this.later(() => this.inner.insertFileCitation!(citation));
  }
  updateFileCitation(citation: FileCitation): Promise<void> {
    return this.later(() => this.inner.updateFileCitation!(citation));
  }
  listFileCitations(workspaceId: string, query?: FileCitationQuery): Promise<FileCitation[]> {
    return this.later(() => this.inner.listFileCitations!(workspaceId, query));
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
