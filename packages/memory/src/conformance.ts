/**
 * A test suite any MemoryBackend can run to show it behaves like the built-in
 * ones. It checks each storage method, transactions and workspace isolation,
 * then drives the real engine over the backend end to end.
 *
 * It needs only `describe` and `it` from the test framework (Vitest, Jest,
 * node:test) and asserts with `node:assert/strict`:
 *
 * ```ts
 * import { describe, it } from 'vitest';
 * import { runMemoryBackendConformance } from '@unisoul-ai/memory/conformance';
 *
 * runMemoryBackendConformance({ name: 'postgres', describe, it, make: () => new PgBackend(pool) });
 * ```
 *
 * Every test makes its own backend and its own workspaces, so a backend on a
 * shared database can run the suite without cleaning up between tests.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Awaitable, MemoryBackend } from './backend.js';
import { MemoryBlobStore, blobSha256, type BlobStore } from './blob-store.js';
import { externalFileUrlKey } from './file-hosting.js';
import { fileMatches, type FileCitation, type FileFind, type WorkspaceFile } from './files.js';
import { MemoryEngine, memorySnapshotSha256 } from './engine.js';
import { hasUnlinkedKnowledge, listActiveWork } from './hubs.js';
import { LocalMemoryStore } from './store.js';
import { memoryNameKey, type NormalizedActor } from './validate.js';
import { memoryRecordNames } from './wikilinks.js';
import { MEMORY_HUB_FILTERS, MEMORY_LINK_TYPES, MEMORY_SPACES, MemoryError } from './types.js';
import type {
  MemoryActor,
  MemoryCreateChange,
  MemoryHub,
  MemoryHubIndex,
  MemoryLink,
  MemoryRecord,
  MemoryRevision,
  MemorySnapshot,
  MemorySearchOptions,
  MemorySprint,
} from './types.js';

export interface MemoryConformanceOptions {
  /** Shown in test names. */
  name: string;
  /** A backend for one test. Called once per test. */
  make: () => Awaitable<MemoryBackend>;
  /** Release a backend after its test. Defaults to `backend.close()`. */
  dispose?: (backend: MemoryBackend) => Awaitable<void>;
  /**
   * A new workspace id. A backend whose database checks foreign keys creates
   * the workspace row here. Defaults to a random uuid.
   */
  newWorkspace?: (backend: MemoryBackend) => Awaitable<string>;
  /** A new Agent connection id in the workspace (same idea). Defaults to a random uuid. */
  newAgent?: (backend: MemoryBackend, workspaceId: string) => Awaitable<string>;
  /**
   * Check Knowledge Hub storage (`getHub`, `upsertHub`, `deleteHub`,
   * `listHubs`). Default true; pass false for a backend that has none yet.
   */
  hubs?: boolean;
  /**
   * Check File and citation storage (`getFile` to `listFileCitations`). Default
   * true; pass false for a backend that has none yet.
   */
  files?: boolean;
  /**
   * Check external Files (`getExternalFileByUrl`, and rows without a hash).
   * Default true; pass false for a backend that only has uploaded Files yet.
   */
  externalFiles?: boolean;
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void>) => void;
}

/** The snapshot whose hash every backend and engine must agree on. */
export const CONFORMANCE_SNAPSHOT: MemorySnapshot = {
  type: 'task',
  title: 'Ship the conformance suite',
  body: 'Every backend runs it.',
  tags: ['memory', 'tests'],
  status: 'in_progress',
  fields: { priority: 'high', assignee: 'Claude' },
  archived_at: null,
  sprint_id: null,
};
/** `memorySnapshotSha256(CONFORMANCE_SNAPSHOT)`. A change here changes every stored hash. */
export const CONFORMANCE_SNAPSHOT_SHA256 =
  'e8a088e291dd2c285676389cbbd280167416442a4d03678a4dde3f49c4ef8807';

const BASE = Date.parse('2026-01-05T09:00:00.000Z');
const at = (minutes: number): Date => new Date(BASE + minutes * 60_000);

/** Optional fields compare as null whether a backend returns null or leaves them out. */
function normalizeRecord(record: MemoryRecord | null): Record<string, unknown> | null {
  if (!record) return null;
  const { ref: _ref, url: _url, ...rest } = record;
  return {
    ...rest,
    createdByUserId: rest.createdByUserId ?? null,
    updatedByUserId: rest.updatedByUserId ?? null,
    sprintId: rest.sprintId ?? null,
    number: rest.number ?? null,
    key: rest.key ?? null,
    assigneeUserId: rest.assigneeUserId ?? null,
    assigneeAgentConnectionId: rest.assigneeAgentConnectionId ?? null,
    aliases: rest.aliases ?? [],
  };
}

function normalizeRevision(revision: MemoryRevision): Record<string, unknown> {
  const { workspaceId: _ws, ...rest } = revision as MemoryRevision & { workspaceId?: string };
  return { ...rest, actorUserId: rest.actorUserId ?? null };
}

function normalizeLink(link: MemoryLink): Record<string, unknown> {
  return {
    ...link,
    createdByUserId: link.createdByUserId ?? null,
    removedByUserId: link.removedByUserId ?? null,
  };
}

function normalizeSprint(sprint: MemorySprint | null): Record<string, unknown> | null {
  if (!sprint) return null;
  const { label: _label, url: _url, ...rest } = sprint;
  return { ...rest, mergedIntoSprintId: rest.mergedIntoSprintId ?? null };
}

function normalizeHub(hub: MemoryHub | null): Record<string, unknown> | null {
  return hub ? { ...hub, addedByUserId: hub.addedByUserId ?? null } : null;
}

const OPTIONAL_QUERIES = [
  'findRecords',
  'summarizeRecords',
  'listAssigneeUsage',
  'findRecordsByName',
] as const;

/** The same backend without its optional queries, so the engine falls back to its own. */
function withoutOptionalQueries(backend: MemoryBackend): MemoryBackend {
  return new Proxy(backend, {
    get(target, property) {
      if ((OPTIONAL_QUERIES as readonly PropertyKey[]).includes(property)) return undefined;
      if (property === 'transaction') {
        return <T>(workspaceId: string, fn: (tx: MemoryBackend) => Promise<T>) =>
          target.transaction(workspaceId, (tx) => fn(withoutOptionalQueries(tx)));
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

interface Context {
  backend: MemoryBackend;
  workspaceId: string;
  otherWorkspaceId: string;
  agentId: string;
  record(values?: Partial<MemoryRecord>): MemoryRecord;
  insert(values?: Partial<MemoryRecord>): Promise<MemoryRecord>;
  link(fromId: string, toId: string, values?: Partial<MemoryLink>): MemoryLink;
  sprint(values?: Partial<MemorySprint>): MemorySprint;
  revision(record: MemoryRecord, values?: Partial<MemoryRevision>): MemoryRevision;
}

/** Register the conformance tests for one backend. */
export function runMemoryBackendConformance(options: MemoryConformanceOptions): void {
  const { describe, it } = options;
  const newWorkspace = options.newWorkspace ?? (() => randomUUID());
  const newAgent = options.newAgent ?? (() => randomUUID());

  async function withBackend(fn: (context: Context) => Promise<void>): Promise<void> {
    const backend = await options.make();
    try {
      const workspaceId = await newWorkspace(backend);
      const otherWorkspaceId = await newWorkspace(backend);
      const agentId = await newAgent(backend, workspaceId);
      let tick = 0;
      const context: Context = {
        backend,
        workspaceId,
        otherWorkspaceId,
        agentId,
        record(values = {}) {
          tick += 1;
          return {
            id: randomUUID(),
            workspaceId,
            type: 'note',
            title: `Record ${tick}`,
            body: '',
            tags: [],
            status: 'active',
            fields: {},
            revision: 1,
            createdAt: at(tick),
            createdByAgentConnectionId: agentId,
            createdByName: 'Claude',
            createdByUserId: null,
            updatedAt: at(tick),
            updatedByAgentConnectionId: agentId,
            updatedByName: 'Claude',
            updatedByUserId: null,
            archivedAt: null,
            sprintId: null,
            number: tick,
            key: null,
            assigneeUserId: null,
            assigneeAgentConnectionId: null,
            ...values,
          };
        },
        async insert(values = {}) {
          const record = context.record(values);
          await backend.transaction(record.workspaceId, async (tx) => {
            await tx.insertRecord(record);
          });
          return record;
        },
        link(fromId, toId, values = {}) {
          tick += 1;
          return {
            id: randomUUID(),
            workspaceId,
            fromId,
            toId,
            linkType: 'related_to',
            reason: 'link',
            createdAt: at(tick),
            createdByAgentConnectionId: agentId,
            createdByName: 'Claude',
            createdByUserId: null,
            removedAt: null,
            removedByAgentConnectionId: null,
            removedByName: null,
            removedByUserId: null,
            removedReason: null,
            ...values,
          };
        },
        sprint(values = {}) {
          tick += 1;
          return {
            id: randomUUID(),
            workspaceId,
            projectId: null,
            name: `Sprint ${tick}`,
            slug: `sprint-${tick}`,
            goal: null,
            startsOn: null,
            endsOn: null,
            status: 'planned',
            position: tick,
            revision: 1,
            startedAt: null,
            completedAt: null,
            completionStats: null,
            archivedAt: null,
            createdAt: at(tick),
            createdByAgentConnectionId: agentId,
            createdByUserId: null,
            createdByName: 'Claude',
            updatedAt: at(tick),
            updatedByAgentConnectionId: agentId,
            updatedByUserId: null,
            updatedByName: 'Claude',
            mergedIntoSprintId: null,
            ...values,
          };
        },
        revision(record, values = {}) {
          tick += 1;
          const snapshot: MemorySnapshot = {
            type: record.type,
            title: record.title,
            body: record.body,
            tags: record.tags,
            status: record.status,
            fields: record.fields,
            archived_at: null,
          };
          return {
            id: randomUUID(),
            recordId: record.id,
            revision: record.revision,
            changeKind: record.revision === 1 ? 'create' : 'update',
            reason: record.revision === 1 ? null : 'Changed',
            snapshot,
            contentSha256: memorySnapshotSha256(snapshot),
            agentConnectionId: agentId,
            actorName: 'Claude',
            actorUserId: null,
            client: 'conformance',
            createdAt: at(tick),
            ...values,
          };
        },
      };
      await fn(context);
    } finally {
      await (options.dispose ? options.dispose(backend) : backend.close?.());
    }
  }

  const test = (name: string, fn: (context: Context) => Promise<void>): void => {
    it(name, () => withBackend(fn));
  };

  describe(`memory backend conformance (${options.name})`, () => {
    it('hashes revision snapshots the agreed way', async () => {
      assert.equal(memorySnapshotSha256(CONFORMANCE_SNAPSHOT), CONFORMANCE_SNAPSHOT_SHA256);
    });

    // ------------------------------------------------------------------ records

    test('stores a record and returns it unchanged', async ({ backend, workspaceId, insert }) => {
      const record = await insert({
        type: 'task',
        title: 'Café plan',
        body: 'Line one\nLine two',
        tags: ['alpha', 'beta'],
        status: 'not_started',
        fields: { priority: 'high', assignee: 'Claude', nested: { a: [1, 2] } },
      });
      assert.deepEqual(
        normalizeRecord(await backend.getRecord(workspaceId, record.id)),
        normalizeRecord(record),
      );
      assert.deepEqual(
        normalizeRecord(await backend.getRecordByNumber(workspaceId, record.number!)),
        normalizeRecord(record),
      );
    });

    test('hands out copies: changing a returned record changes nothing stored', async (c) => {
      const record = await c.insert({ tags: ['one'] });
      const loaded = (await c.backend.getRecord(c.workspaceId, record.id))!;
      loaded.tags.push('two');
      loaded.title = 'Changed';
      loaded.fields.extra = true;
      const again = (await c.backend.getRecord(c.workspaceId, record.id))!;
      assert.deepEqual(again.tags, ['one']);
      assert.equal(again.title, record.title);
      assert.deepEqual(again.fields, {});
    });

    test('updates a record in place', async ({ backend, workspaceId, insert }) => {
      const record = await insert({ type: 'project', status: 'planned', key: 'DEV' });
      const updated: MemoryRecord = {
        ...record,
        title: 'Renamed',
        status: 'active',
        revision: 2,
        updatedAt: at(500),
        updatedByName: 'Other',
        archivedAt: at(501),
        key: 'DEVX',
      };
      await backend.transaction(workspaceId, async (tx) => {
        await tx.updateRecord(updated);
      });
      assert.deepEqual(
        normalizeRecord(await backend.getRecord(workspaceId, record.id)),
        normalizeRecord(updated),
      );
    });

    test('keeps workspaces apart', async (c) => {
      const mine = await c.insert();
      const otherAgent = await newAgent(c.backend, c.otherWorkspaceId);
      const theirs = await c.insert({
        workspaceId: c.otherWorkspaceId,
        number: mine.number,
        createdByAgentConnectionId: otherAgent,
        updatedByAgentConnectionId: otherAgent,
      });
      assert.equal(await c.backend.getRecord(c.otherWorkspaceId, mine.id), null);
      assert.equal(await c.backend.getRecord(c.workspaceId, theirs.id), null);
      assert.equal((await c.backend.getRecordByNumber(c.workspaceId, mine.number!))!.id, mine.id);
      assert.deepEqual(
        (await c.backend.listRecords(c.workspaceId, { includeArchived: true })).map((r) => r.id),
        [mine.id],
      );
      assert.deepEqual(await c.backend.listLinks(c.otherWorkspaceId), []);
      assert.equal((await c.backend.textSearch(c.otherWorkspaceId, 'record')).has(mine.id), false);
    });

    test('lists records by type, archive state, ids and sprint', async (c) => {
      const sprint = c.sprint();
      await c.backend.transaction(c.workspaceId, async (tx) => {
        await tx.insertSprint(sprint);
      });
      const note = await c.insert();
      const task = await c.insert({ type: 'task', status: 'not_started', sprintId: sprint.id });
      const backlog = await c.insert({ type: 'task', status: 'not_started' });
      const archived = await c.insert({ archivedAt: at(900), status: 'archived' });
      const ids = async (query: Parameters<MemoryBackend['listRecords']>[1]) =>
        (await c.backend.listRecords(c.workspaceId, query)).map((r) => r.id).sort();
      assert.deepEqual(await ids({}), [note.id, task.id, backlog.id].sort());
      assert.deepEqual(
        await ids({ includeArchived: true }),
        [note.id, task.id, backlog.id, archived.id].sort(),
      );
      assert.deepEqual(await ids({ type: 'task' }), [task.id, backlog.id].sort());
      assert.deepEqual(await ids({ ids: [note.id, archived.id] }), [note.id]);
      assert.deepEqual(
        await ids({ ids: [note.id, archived.id], includeArchived: true }),
        [note.id, archived.id].sort(),
      );
      assert.deepEqual(await ids({ sprintId: sprint.id }), [task.id]);
    });

    test('allocates record numbers 1, 2, 3 per workspace', async (c) => {
      // Fresh workspaces with no records: numbering starts at 1.
      const take = (workspaceId: string) =>
        c.backend.transaction(workspaceId, async (tx) => tx.allocateRecordNumber(workspaceId));
      assert.equal(await take(c.workspaceId), 1);
      assert.equal(await take(c.workspaceId), 2);
      assert.equal(await take(c.otherWorkspaceId), 1);
      assert.equal(await take(c.workspaceId), 3);
    });

    // ----------------------------------------------------------------- search

    test('text search matches title and body, ranks title matches higher', async (c) => {
      const inTitle = await c.insert({ title: 'Quarterly roadmap review' });
      const inBody = await c.insert({
        title: 'Notes',
        body: 'We discussed the roadmap at length.',
      });
      const neither = await c.insert({ title: 'Lunch order', body: 'Sandwiches' });
      const archived = await c.insert({
        title: 'Old roadmap',
        archivedAt: at(800),
        status: 'archived',
      });
      const ranks = await c.backend.textSearch(c.workspaceId, 'roadmap');
      assert.ok(ranks instanceof Map);
      assert.equal(ranks.has(neither.id), false);
      assert.equal(ranks.has(inTitle.id), true);
      assert.equal(ranks.has(inBody.id), true);
      assert.equal(ranks.has(archived.id), true, 'archived records are searched too');
      assert.ok(ranks.get(inTitle.id)! > ranks.get(inBody.id)!, 'title outranks body');
      assert.equal((await c.backend.textSearch(c.workspaceId, 'zzzunmatched')).size, 0);
    });

    test('text search sees updated text', async (c) => {
      const record = await c.insert({ title: 'Alpha' });
      await c.backend.transaction(c.workspaceId, async (tx) => {
        await tx.updateRecord({ ...record, title: 'Bravo', revision: 2, updatedAt: at(600) });
      });
      assert.equal((await c.backend.textSearch(c.workspaceId, 'alpha')).has(record.id), false);
      assert.equal((await c.backend.textSearch(c.workspaceId, 'bravo')).has(record.id), true);
    });

    // -------------------------------------------------------------- revisions

    test('stores revisions newest first and lists the Agents that wrote', async (c) => {
      const record = await c.insert();
      const second = { ...record, revision: 2 };
      const otherAgent = await newAgent(c.backend, c.workspaceId);
      const first = c.revision(record, { actorName: 'Claude old name' });
      const later = c.revision(second, { actorName: 'Claude' });
      const byOther = c.revision(
        { ...record, revision: 3 },
        {
          agentConnectionId: otherAgent,
          actorName: 'Codex',
        },
      );
      const byPerson = c.revision(
        { ...record, revision: 4 },
        {
          agentConnectionId: null,
          actorName: 'Ben',
        },
      );
      await c.backend.transaction(c.workspaceId, async (tx) => {
        for (const revision of [first, later, byOther, byPerson]) {
          await tx.insertRevision(c.workspaceId, revision);
        }
      });
      const listed = await c.backend.listRevisions(c.workspaceId, record.id);
      assert.deepEqual(
        listed.map((revision) => revision.revision),
        [4, 3, 2, 1],
      );
      assert.deepEqual(normalizeRevision(listed[3]!), normalizeRevision(first));
      assert.deepEqual(await c.backend.listRevisions(c.otherWorkspaceId, record.id), []);
      const agents = (await c.backend.listRevisionAgents(c.workspaceId)).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      assert.deepEqual(agents, [
        { agentConnectionId: c.agentId, name: 'Claude' },
        { agentConnectionId: otherAgent, name: 'Codex' },
      ]);
    });

    // ------------------------------------------------------------------ links

    test('stores links, filters them, and keeps removed ones', async (c) => {
      const project = await c.insert({ type: 'project', status: 'planned' });
      const task = await c.insert({ type: 'task', status: 'not_started' });
      const other = await c.insert({ type: 'task', status: 'not_started' });
      const contains = c.link(project.id, task.id, { linkType: 'contains' });
      const depends = c.link(task.id, other.id, { linkType: 'depends_on' });
      const related = c.link(project.id, other.id, { linkType: 'related_to' });
      await c.backend.transaction(c.workspaceId, async (tx) => {
        for (const link of [contains, depends, related]) await tx.insertLink(link);
      });
      const ids = async (query: Parameters<MemoryBackend['listLinks']>[1]) =>
        (await c.backend.listLinks(c.workspaceId, query)).map((link) => link.id);
      assert.deepEqual(await ids({}), [contains.id, depends.id, related.id], 'oldest first');
      assert.deepEqual(await ids({ fromId: project.id }), [contains.id, related.id]);
      assert.deepEqual(await ids({ toId: other.id }), [depends.id, related.id]);
      assert.deepEqual(await ids({ eitherId: task.id }), [contains.id, depends.id]);
      assert.deepEqual(await ids({ linkType: 'contains' }), [contains.id]);
      assert.deepEqual(await ids({ fromId: project.id, linkType: 'related_to' }), [related.id]);
      assert.deepEqual(
        normalizeLink((await c.backend.listLinks(c.workspaceId, { toId: task.id }))[0]!),
        normalizeLink(contains),
      );

      const removed: MemoryLink = {
        ...related,
        removedAt: at(700),
        removedByAgentConnectionId: c.agentId,
        removedByName: 'Claude',
        removedReason: 'Not related',
      };
      await c.backend.transaction(c.workspaceId, async (tx) => {
        await tx.updateLink(removed);
      });
      assert.deepEqual(await ids({}), [contains.id, depends.id]);
      assert.deepEqual(await ids({ activeOnly: false }), [contains.id, depends.id, related.id]);
      assert.deepEqual(
        normalizeLink(
          (
            await c.backend.listLinks(c.workspaceId, { activeOnly: false, eitherId: other.id })
          ).find((link) => link.id === related.id)!,
        ),
        normalizeLink(removed),
      );
    });

    // ---------------------------------------------------------------- sprints

    test('stores sprints and lists them by position, then creation, then id', async (c) => {
      const project = await c.insert({ type: 'project', status: 'planned' });
      const workspaceLate = c.sprint({ position: 2 });
      const workspaceEarly = c.sprint({ position: 1 });
      const projectSprint = c.sprint({ projectId: project.id, position: 1 });
      const archived = c.sprint({ position: 0, archivedAt: at(950) });
      await c.backend.transaction(c.workspaceId, async (tx) => {
        for (const sprint of [workspaceLate, workspaceEarly, projectSprint, archived]) {
          await tx.insertSprint(sprint);
        }
      });
      const ids = async (query: Parameters<MemoryBackend['listSprints']>[1]) =>
        (await c.backend.listSprints(c.workspaceId, query)).map((sprint) => sprint.id);
      assert.deepEqual(await ids({ projectId: null }), [workspaceEarly.id, workspaceLate.id]);
      assert.deepEqual(await ids({ projectId: project.id }), [projectSprint.id]);
      assert.deepEqual(await ids({}), [workspaceEarly.id, projectSprint.id, workspaceLate.id]);
      assert.deepEqual(await ids({ includeArchived: true, projectId: null }), [
        archived.id,
        workspaceEarly.id,
        workspaceLate.id,
      ]);
      assert.deepEqual(
        normalizeSprint(await c.backend.getSprint(c.workspaceId, projectSprint.id)),
        normalizeSprint(projectSprint),
      );
      assert.equal(await c.backend.getSprint(c.otherWorkspaceId, projectSprint.id), null);
    });

    test('updates a sprint, completion stats included', async (c) => {
      const sprint = c.sprint({ goal: 'Ship it', startsOn: '2026-01-05', endsOn: '2026-01-16' });
      const target = c.sprint();
      await c.backend.transaction(c.workspaceId, async (tx) => {
        await tx.insertSprint(sprint);
        await tx.insertSprint(target);
      });
      const done: MemorySprint = {
        ...sprint,
        status: 'completed',
        revision: 3,
        startedAt: at(1000),
        completedAt: at(1100),
        completionStats: {
          total: 3,
          done: 2,
          unfinished: 1,
          moved_to: { sprint_id: null, count: 1 },
          by_status: { done: 2, in_progress: 1 },
          started_at: at(1000).toISOString(),
          completed_at: at(1100).toISOString(),
        },
        updatedAt: at(1100),
        mergedIntoSprintId: target.id,
      };
      await c.backend.transaction(c.workspaceId, async (tx) => {
        await tx.updateSprint(done);
      });
      assert.deepEqual(
        normalizeSprint(await c.backend.getSprint(c.workspaceId, sprint.id)),
        normalizeSprint(done),
      );
    });

    // ----------------------------------------------------------- transactions

    test('a transaction that throws leaves nothing behind', async (c) => {
      const kept = await c.insert();
      const doomed = c.record({ type: 'task', status: 'not_started' });
      let allocated = 0;
      await assert.rejects(
        c.backend.transaction(c.workspaceId, async (tx) => {
          allocated = await tx.allocateRecordNumber(c.workspaceId);
          await tx.insertRecord({ ...doomed, number: 999 });
          await tx.insertRevision(c.workspaceId, c.revision(doomed));
          await tx.insertLink(c.link(kept.id, doomed.id));
          await tx.insertSprint(c.sprint());
          await tx.updateRecord({ ...kept, title: 'Changed', revision: 2 });
          throw new Error('rollback please');
        }),
        /rollback please/,
      );
      assert.equal(await c.backend.getRecord(c.workspaceId, doomed.id), null);
      assert.equal((await c.backend.getRecord(c.workspaceId, kept.id))!.title, kept.title);
      assert.deepEqual(await c.backend.listRevisions(c.workspaceId, doomed.id), []);
      assert.deepEqual(await c.backend.listLinks(c.workspaceId, { activeOnly: false }), []);
      assert.deepEqual(await c.backend.listSprints(c.workspaceId, { includeArchived: true }), []);
      const next = await c.backend.transaction(c.workspaceId, async (tx) =>
        tx.allocateRecordNumber(c.workspaceId),
      );
      assert.equal(next, allocated, 'the rolled-back number is handed out again');
    });

    test('a transaction returns what its function returns', async ({ backend, workspaceId }) => {
      assert.equal(await backend.transaction(workspaceId, async () => 42), 42);
    });

    test('concurrent backends serialize writes to one workspace', async (c) => {
      if (c.backend.concurrency !== 'concurrent') return;
      const events: string[] = [];
      const slow = c.backend.transaction(c.workspaceId, async (tx) => {
        events.push('first start');
        await tx.allocateRecordNumber(c.workspaceId);
        await new Promise((resolve) => setTimeout(resolve, 30));
        events.push('first end');
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const fast = c.backend.transaction(c.workspaceId, async (tx) => {
        events.push('second start');
        await tx.allocateRecordNumber(c.workspaceId);
        events.push('second end');
      });
      await Promise.all([slow, fast]);
      assert.deepEqual(events, ['first start', 'first end', 'second start', 'second end']);
    });

    // ------------------------------------------------------ optional queries

    test('answers the optional queries the way the engine does without them', async (c) => {
      const implemented = OPTIONAL_QUERIES.filter(
        (name) => typeof (c.backend as unknown as Record<string, unknown>)[name] === 'function',
      );
      if (implemented.length === 0) return;
      // Three writes per minute, so some records share an updated time and the
      // id breaks the tie.
      let calls = 0;
      const now = () => at(Math.floor(calls++ / 3));
      const own = new MemoryEngine(c.backend, { now });
      const fallback = new MemoryEngine(withoutOptionalQueries(c.backend), { now });
      const actor: NormalizedActor = {
        agentConnectionId: c.agentId,
        name: 'Claude',
        client: 'test',
        userId: null,
      };
      const ws = c.workspaceId;
      const create = async (change: Record<string, unknown>) =>
        (
          await own.commitChange(ws, actor, {
            change: { kind: 'create', ...change } as never,
          })
        ).record;

      const app = await create({ type: 'project', title: 'Search app' });
      const ops = await create({ type: 'project', title: 'Operations' });
      const agent = { agentConnectionId: c.agentId, name: 'Claude' };
      const tasks = [
        await create({
          type: 'task',
          title: 'Index records',
          parentProjectId: app.id,
          fields: { priority: 'high', order: 2, area: 'Backend' },
          tags: ['red'],
          assignee: agent,
        }),
        await create({
          type: 'task',
          title: 'Page results',
          parentProjectId: app.id,
          fields: { priority: 'urgent', order: 1 },
          assignee: 'Ana',
        }),
        await create({
          type: 'task',
          title: 'Sort results',
          parentProjectId: app.id,
          fields: { order: 2, area: 'backend' },
          tags: ['red', 'blue'],
          status: 'in_progress',
        }),
        await create({
          type: 'task',
          title: 'Write docs',
          parentProjectId: app.id,
          fields: { priority: 'low' },
          assignee: 'Ana',
          status: 'done',
        }),
        await create({
          type: 'task',
          title: 'Rotate keys',
          parentProjectId: ops.id,
          fields: { priority: 'high' },
          assignee: agent,
        }),
        await create({
          type: 'task',
          title: 'Loose task',
          fields: { area: 'Frontend', order: 0.5 },
          assignee: 'Bo',
        }),
        await create({
          type: 'task',
          title: 'Old task',
          parentProjectId: ops.id,
          fields: { priority: 'medium' },
          tags: ['red'],
        }),
      ];
      // A project with its own statuses: finished follows the category, not the name.
      const prospects = await create({
        type: 'project',
        title: 'Prospects',
        fields: {
          statuses: [
            { key: 'contacted', label: 'Contacted', category: 'active' },
            { key: 'booked', label: 'Booked', category: 'done' },
            { key: 'done', label: 'Called', category: 'waiting' },
          ],
        },
      });
      for (const [title, status] of [
        ['Prospect one', 'contacted'],
        ['Prospect two', 'booked'],
        ['Prospect three', 'done'],
      ]) {
        await create({
          type: 'task',
          title,
          status,
          parentProjectId: prospects.id,
          assignee: 'Ana',
        });
      }
      const retired = await create({
        type: 'task',
        title: 'Retired task',
        fields: { priority: 'low' },
        assignee: 'Zed',
      });
      const oldProject = await create({ type: 'project', title: 'Archived project' });
      await create({ type: 'note', title: 'Search notes', tags: ['red'] });
      await create({ type: 'decision', title: 'Use Postgres', status: 'accepted' });
      const runbook = await create({ type: 'note', title: 'Ops runbook', parentProjectId: ops.id });
      const sprint = await own.createSprint(ws, actor, { projectId: app.id, name: 'Search one' });
      await own.startSprint(ws, actor, sprint.id);
      await own.assignSprint(ws, actor, {
        taskIds: [tasks[0]!.id, tasks[2]!.id],
        sprintId: sprint.id,
      });
      const later = await own.createSprint(ws, actor, { name: 'Workspace later' });
      await own.assignSprint(ws, actor, { taskIds: [tasks[5]!.id], sprintId: later.id });
      const midway = at(Math.floor(calls / 6)).toISOString();
      await own.commitChange(ws, actor, {
        change: { kind: 'archive', id: tasks[6]!.id, reason: 'Gone' },
      });
      for (const record of [retired, oldProject]) {
        await own.commitChange(ws, actor, {
          change: { kind: 'archive', id: record.id, reason: 'Retired' },
        });
      }
      // A removed contains link no longer puts a task in its old project.
      await own.commitChange(ws, actor, {
        change: {
          kind: 'unlink',
          fromId: app.id,
          toId: tasks[1]!.id,
          linkType: 'contains',
          reason: 'Moved',
        },
      });
      await own.commitChange(ws, actor, {
        change: {
          kind: 'link',
          fromId: ops.id,
          toId: tasks[1]!.id,
          linkType: 'contains',
          reason: 'Moved',
        },
      });

      const spaceSearches: Array<[MemorySearchOptions, null]> = MEMORY_SPACES.flatMap((space) =>
        (
          [
            {},
            { includeArchived: true },
            { sort: 'priority' },
            { type: 'note' },
            { projectId: ops.id, includeArchived: true },
            { query: 'records' },
            ...(options.hubs === false ? [] : MEMORY_HUB_FILTERS.map((hub) => ({ hub }))),
          ] satisfies MemorySearchOptions[]
        ).map((search): [MemorySearchOptions, null] => [{ ...search, space }, null]),
      );
      const hubSearches: Array<[MemorySearchOptions, null]> = [];
      if (options.hubs !== false) {
        // A hub of each kind that counts: a project, a task in a project, an
        // archived task and a note.
        for (const id of [ops.id, tasks[0]!.id, tasks[6]!.id, runbook.id]) {
          await c.backend.transaction(ws, async (tx) => {
            await tx.upsertHub!({
              workspaceId: ws,
              recordId: id,
              slug: null,
              displayOrder: 0,
              addedAt: at(0),
              addedByAgentConnectionId: c.agentId,
              addedByUserId: null,
              addedByName: 'Claude',
            });
          });
        }
        for (const hub of MEMORY_HUB_FILTERS) {
          for (const search of [
            {},
            { includeArchived: true },
            { type: 'task', sort: 'priority' },
            { projectId: ops.id, includeArchived: true },
            { query: 'records' },
          ] satisfies MemorySearchOptions[]) {
            hubSearches.push([{ ...search, hub }, null]);
          }
        }
      }

      const searches: Array<[MemorySearchOptions, NormalizedActor | null]> = [
        [{}, null],
        [{ type: 'task' }, null],
        [{ sort: 'priority' }, null],
        [{ type: 'task', sort: 'priority', includeArchived: true }, null],
        [{ projectId: app.id }, null],
        [{ projectId: ops.id, includeArchived: true }, null],
        [{ projectId: app.id, sort: 'priority' }, null],
        [{ status: 'in_progress' }, null],
        [{ status: 'booked' }, null],
        [{ type: 'task', status: 'contacted', projectId: prospects.id }, null],
        [{ priority: 'high' }, null],
        [{ priority: 'none' }, null],
        [{ assigneeId: c.agentId }, null],
        [{ assignedToMe: true }, actor],
        [
          { assignedToMe: true },
          { agentConnectionId: null, name: 'ANA', client: 'test', userId: null },
        ],
        [{ assignee: 'ana' }, null],
        [{ area: 'backend' }, null],
        [{ tag: 'red', includeArchived: true }, null],
        [{ updatedSince: midway }, null],
        [{ sprint: 'backlog' }, null],
        [{ sprint: 'active' }, null],
        [{ sprint: 'future' }, null],
        [{ sprintId: sprint.id }, null],
        [{ sprint: 'next' }, null],
        [{ sprint: later.slug }, null],
        [{ projectId: app.id, sprint: 'backlog', type: 'task' }, null],
        [{ includeArchived: true }, null],
        ...hubSearches,
        ...spaceSearches,
      ];
      for (const [search, who] of searches) {
        const pages = async (engine: MemoryEngine) => {
          const seen: string[][] = [];
          let cursor: string | null = null;
          do {
            const result = await engine.search(
              ws,
              { ...search, limit: 2, ...(cursor ? { cursor } : {}) },
              who,
            );
            seen.push(result.items.map((item) => item.record.title));
            cursor = result.nextCursor;
          } while (cursor && seen.length < 20);
          return seen;
        };
        assert.deepEqual(
          await pages(own),
          await pages(fallback),
          `search ${JSON.stringify(search)}`,
        );
      }

      for (const includeArchived of [false, true]) {
        for (const hub of [undefined, ...MEMORY_HUB_FILTERS]) {
          for (const space of [undefined, ...MEMORY_SPACES]) {
            assert.deepEqual(
              await own.getSummary(ws, { includeArchived, hub, space }),
              await fallback.getSummary(ws, { includeArchived, hub, space }),
              `summary includeArchived=${includeArchived} hub=${hub} space=${space}`,
            );
          }
        }
      }
      const assignees = await own.listAssignees(ws);
      assert.deepEqual(assignees, await fallback.listAssignees(ws));
      // Page results, Prospect one and Prospect three are open.
      assert.equal(assignees.find((option) => option.name === 'Ana')?.taskCount, 3);
      await own.settled();
      await fallback.settled();
    });

    // ------------------------------------------------------------------ graph

    test('stores aliases, the knowledge types and every link type', async (c) => {
      const aliased = await c.insert({ aliases: ['Acme', 'ACME Pty Ltd'] });
      const load = async (id: string) =>
        normalizeRecord(await c.backend.getRecord(c.workspaceId, id));
      assert.deepEqual(await load(aliased.id), normalizeRecord(aliased));
      const { aliases: _aliases, ...rest } = aliased;
      const cleared: MemoryRecord = { ...rest, revision: 2 };
      await c.backend.transaction(c.workspaceId, async (tx) => {
        await tx.updateRecord(cleared);
      });
      assert.deepEqual(await load(aliased.id), normalizeRecord(cleared));
      for (const type of ['person', 'concept', 'source'] as const) {
        const record = await c.insert({ type });
        assert.deepEqual(await load(record.id), normalizeRecord(record));
      }
      const from = await c.insert({ type: 'project' });
      const to = await c.insert();
      for (const linkType of MEMORY_LINK_TYPES) {
        const link = c.link(from.id, to.id, { linkType });
        await c.backend.transaction(c.workspaceId, async (tx) => {
          await tx.insertLink(link);
        });
        assert.deepEqual(
          (await c.backend.listLinks(c.workspaceId, { linkType })).map(normalizeLink),
          [normalizeLink(link)],
        );
      }
    });

    test('finds records by title and alias, when it has that query', async (c) => {
      if (!c.backend.findRecordsByName) return;
      const title = await c.insert({ title: '  Café   Plan ' });
      const alias = await c.insert({ title: 'Other', aliases: ['x', 'Café plan'] });
      const archived = await c.insert({ title: 'CAFÉ PLAN', archivedAt: at(900) });
      await c.insert({ title: 'Café plans' });
      await c.insert({
        title: 'Café plan',
        workspaceId: c.otherWorkspaceId,
        createdByAgentConnectionId: null,
        updatedByAgentConnectionId: null,
      });
      const name = memoryNameKey('Café plan');
      const found = await c.backend.findRecordsByName(c.workspaceId, [name, 'nothing']);
      assert.equal(
        found.every((record) => record.workspaceId === c.workspaceId),
        true,
      );
      // It may return more; the engine compares again.
      assert.deepEqual(
        found
          .filter((record) => memoryRecordNames(record).includes(name))
          .map((record) => record.id)
          .sort(),
        [title.id, alias.id, archived.id].sort(),
      );
    });

    test('keeps mentions links in step with wikilinks, and reads the graph', async (c) => {
      const store = new LocalMemoryStore(c.backend, {
        workspaceId: c.workspaceId,
        defaultActor: { agentConnectionId: c.agentId, name: 'Claude' },
      });
      const create = async (
        type: MemoryCreateChange['type'],
        title: string,
        extra: Partial<MemoryCreateChange> = {},
      ) => store.commitChange({ change: { kind: 'create', type, title, ...extra } });
      const mentions = async (id: string) =>
        (await store.getRecord(id)).linksOut
          .filter((link) => link.linkType === 'mentions')
          .map((link) => link.other.id)
          .sort();

      const pricing = (await create('note', 'Pricing', { aliases: ['Price list'] })).record;
      const project = (await create('project', 'Launch', { key: 'LCH' })).record;
      const task = (await create('task', 'Ship', { parentProjectId: project.id })).record;
      const page = await create('note', 'Overview', {
        body: `See [[pricing]], [[price list|prices]] and [[${task.ref}]].\nThen [[Roadmap page]].`,
      });
      assert.deepEqual(page.unresolvedLinks, [
        { target: 'Roadmap page', reason: 'missing', line: 2 },
      ]);
      assert.deepEqual(await mentions(page.record.id), [pricing.id, task.id].sort());

      // A page created later under that title is linked, without a new revision.
      const roadmap = (await create('note', 'Roadmap page')).record;
      assert.equal((await mentions(page.record.id)).includes(roadmap.id), true);
      assert.equal((await store.getRecord(page.record.id)).record.revision, 1);

      const backlinks = await store.getBacklinks(roadmap.id);
      assert.deepEqual(
        backlinks.groups.map(({ linkType, links }) => [linkType, links[0]!.from.id]),
        [['mentions', page.record.id]],
      );
      assert.deepEqual(backlinks.groups[0]!.links[0]!.mention, {
        line: 2,
        text: 'Then [[Roadmap page]].',
      });

      const graph = await store.getGraph(pricing.id, { depth: 3 });
      assert.deepEqual(
        graph.nodes.map((node) => [node.id, node.depth]).sort(),
        [
          [pricing.id, 0],
          [page.record.id, 1],
          [task.id, 2],
          [roadmap.id, 2],
          [project.id, 3],
        ].sort(),
      );
      assert.equal(graph.edges.length, 4);
      assert.equal((await store.getPath(pricing.id, project.id)).length, 3);

      // Out of the body, out of the links. The manual link stays.
      await store.commitChange({
        change: {
          kind: 'link',
          fromId: page.record.id,
          toId: pricing.id,
          linkType: 'related_to',
        },
      });
      await store.commitChange({
        change: {
          kind: 'update',
          id: page.record.id,
          expectedRevision: 1,
          reason: 'Shorter',
          patch: { body: 'See [[Nowhere]].' },
        },
      });
      assert.deepEqual(await mentions(page.record.id), []);
      assert.equal((await store.getBacklinks(pricing.id)).groups[0]!.linkType, 'related_to');

      const report = await store.lint();
      assert.deepEqual(
        report.findings
          .filter((finding) => finding.kind === 'broken_link')
          .map((finding) => [finding.record.id, finding.link!.target]),
        [[page.record.id, 'Nowhere']],
      );
      assert.deepEqual(
        report.findings
          .filter((finding) => finding.kind === 'orphan_page')
          .map((finding) => finding.record.id),
        [roadmap.id],
      );
      await assert.rejects(
        store.getGraph(pricing.id, {}, { workspaceId: c.otherWorkspaceId }),
        (error: unknown) => error instanceof MemoryError && error.code === 'not_found',
      );
      assert.equal((await store.lint({}, { workspaceId: c.otherWorkspaceId })).total, 0);
    });

    // ----------------------------------------------------------------- spaces

    test('splits records into Knowledge and Project spaces', async (c) => {
      const store = new LocalMemoryStore(c.backend, {
        workspaceId: c.workspaceId,
        defaultActor: { agentConnectionId: c.agentId, name: 'Claude' },
      });
      const create = async (
        type: 'project' | 'task' | 'note' | 'decision',
        title: string,
        extra: { parentProjectId?: string; fields?: Record<string, unknown> } = {},
      ) =>
        (await store.commitChange({ change: { kind: 'create', type, title, ...extra } })).record.id;
      const project = await create('project', 'Launch');
      const inside = { parentProjectId: project };
      const work = [
        project,
        await create('task', 'Launch page', inside),
        await create('task', 'Loose task'),
        await create('note', 'Launch minutes', inside),
        await create('decision', 'Launch in May', inside),
        await create('note', 'Launch scratch', { fields: { space: 'project' } }),
      ];
      const knowledge = [
        await create('note', 'Launch playbook'),
        await create('decision', 'Launch weekly'),
        await create('note', 'Launch lessons', { ...inside, fields: { space: 'knowledge' } }),
      ];
      const walk = async (search: MemorySearchOptions) => {
        const ids: string[] = [];
        let cursor: string | null = null;
        do {
          const page = await store.search({ ...search, limit: 2, cursor });
          assert.equal(page.items.length === 2 || page.nextCursor === null, true);
          for (const hit of page.items) {
            ids.push(hit.record.id);
            assert.equal(hit.space, search.space);
          }
          cursor = page.nextCursor;
        } while (cursor);
        return ids.sort();
      };
      for (const search of [{}, { sort: 'priority' as const }]) {
        assert.deepEqual(await walk({ ...search, space: 'knowledge' }), [...knowledge].sort());
        assert.deepEqual(await walk({ ...search, space: 'project' }), [...work].sort());
        assert.deepEqual(await walk(search), [...knowledge, ...work].sort());
      }
      assert.equal((await walk({ query: 'launch', space: 'knowledge' })).length, 3);
      assert.deepEqual(await walk({ projectId: project, space: 'knowledge' }), [knowledge[2]]);
      assert.equal((await store.getSummary()).total, 9);
      assert.equal((await store.getSummary({ space: 'knowledge' })).total, 3);
      const summary = await store.getSummary({ space: 'project' });
      assert.deepEqual([summary.total, summary.projects[0]!.taskCount], [6, 1]);
      assert.equal((await store.getRecord(knowledge[2]!)).space, 'knowledge');
      assert.equal((await store.getRecord(work[3]!)).space, 'project');
    });

    // --------------------------------------------------- the engine end to end

    test('runs the memory engine end to end', async (c) => {
      const actor: MemoryActor = { agentConnectionId: c.agentId, name: 'Claude', client: 'test' };
      const store = new LocalMemoryStore(c.backend, {
        workspaceId: c.workspaceId,
        defaultActor: actor,
      });
      const project = (
        await store.commitChange({
          change: { kind: 'create', type: 'project', title: 'Conformance project' },
        })
      ).record;
      assert.equal(project.key, 'CP');
      assert.equal(project.number, 1);

      const batch = await store.commitBatch({
        operations: [
          {
            action: 'create',
            clientRef: 'spec',
            change: {
              kind: 'create',
              type: 'task',
              title: 'Write the spec',
              parentProjectId: project.id,
              fields: { priority: 'high' },
            },
          },
          {
            action: 'create',
            clientRef: 'build',
            change: {
              kind: 'create',
              type: 'task',
              title: 'Build the backend',
              body: 'Postgres first.',
              parentProjectId: project.id,
            },
          },
          {
            action: 'link',
            change: { kind: 'link', fromId: '@build', toId: '@spec', linkType: 'depends_on' },
          },
        ],
      });
      assert.equal(
        batch.results.every((item) => item.ok),
        true,
      );
      const specId = batch.clientRefs.spec!.id;
      const buildId = batch.clientRefs.build!.id;
      assert.equal(batch.clientRefs.spec!.ref, 'CP-2');

      await assert.rejects(
        store.commitChange({
          change: { kind: 'link', fromId: specId, toId: buildId, linkType: 'depends_on' },
        }),
        (error: { code?: string }) => error.code === 'cycle_detected',
      );
      await assert.rejects(
        store.commitBatch({
          operations: [
            {
              action: 'create',
              change: { kind: 'create', type: 'note', title: 'Rolled back' },
            },
            {
              action: 'update',
              change: { kind: 'update', id: specId, expectedRevision: 99, reason: 'x', patch: {} },
            },
          ],
        }),
      );
      assert.equal((await store.search({ query: 'rolled' })).items.length, 0);

      const updated = await store.commitChange({
        change: {
          kind: 'update',
          id: specId,
          expectedRevision: 1,
          reason: 'Started',
          patch: { status: 'in_progress' },
        },
      });
      assert.equal(updated.revision, 2);
      await assert.rejects(
        store.commitChange({
          change: {
            kind: 'update',
            id: specId,
            expectedRevision: 1,
            reason: 'Stale',
            patch: { title: 'Stale' },
          },
        }),
        (error: { code?: string }) => error.code === 'revision_conflict',
      );

      const sprint = await store.createSprint({ projectId: project.id, name: 'Sprint one' });
      await store.startSprint({ sprintId: sprint.id });
      await store.assignSprint({ taskIds: [specId, buildId], sprintId: sprint.id });
      const board = await store.getBoard({ sprintId: sprint.id });
      assert.equal(
        board.columns.reduce((sum, column) => sum + column.tasks.length, 0),
        2,
      );

      const found = await store.search({ query: 'postgres' });
      assert.deepEqual(
        found.items.map((item) => item.record.id),
        [buildId],
      );
      const inProject = await store.search({ projectId: 'CP', type: 'task' });
      assert.equal(inProject.items.length, 2);
      const byRef = await store.getRecord('CP-3');
      assert.equal(byRef.record.id, buildId);
      assert.equal(
        byRef.linksOut.some((link) => link.other.id === specId),
        true,
      );

      const complete = await store.completeSprint({
        sprintId: sprint.id,
        reason: 'Done for now',
        unfinishedTo: 'backlog',
      });
      assert.equal(complete.completed, true);

      await store.commitChange({
        change: { kind: 'archive', id: buildId, reason: 'Dropped' },
      });
      const history = await store.getHistory(buildId);
      assert.deepEqual(history.map((revision) => revision.changeKind)[0], 'archive');
      const summary = await store.getSummary();
      assert.equal(summary.byType.task, 1);
      assert.equal(summary.projects[0]!.taskCount, 1);
      await store.close();
    });

    test('runs a project with its own task statuses end to end', async (c) => {
      const store = new LocalMemoryStore(c.backend, {
        workspaceId: c.workspaceId,
        defaultActor: { name: 'Claude' },
      });
      const statuses = [
        { key: 'not_contacted', label: 'Not contacted', category: 'todo' },
        { key: 'contacted', label: 'Contacted', category: 'active', tone: 'info' },
        { key: 'booked', label: 'Booked', category: 'done' },
      ];
      const project = (
        await store.commitChange({
          change: { kind: 'create', type: 'project', title: 'Prospects', fields: { statuses } },
        })
      ).record;
      // Stored and read back as written, order included.
      assert.deepEqual((await store.getRecord(project.id)).record.fields, { statuses });

      const sprint = await store.createSprint({ projectId: project.id, name: 'Outreach' });
      await store.startSprint({ sprintId: sprint.id });
      const add = async (title: string, status?: string) =>
        (
          await store.commitChange({
            change: {
              kind: 'create',
              type: 'task',
              title,
              parentProjectId: project.id,
              sprintId: sprint.id,
              ...(status ? { status } : {}),
            },
          })
        ).record;
      const acme = await add('Acme');
      const booked = await add('Globex', 'booked');
      assert.equal(acme.status, 'not_contacted');
      await assert.rejects(
        add('Initech', 'in_progress'),
        (error: { code?: string }) => error.code === 'validation_failed',
      );
      assert.deepEqual(
        (await store.search({ status: 'booked' })).items.map((item) => item.record.id),
        [booked.id],
      );
      const board = await store.getBoard({ sprintId: sprint.id });
      assert.deepEqual(
        board.columns.map((column) => [column.status, column.tasks.length]),
        [
          ['not_contacted', 1],
          ['contacted', 0],
          ['booked', 1],
          ['archived', 0],
        ],
      );
      await assert.rejects(
        store.commitChange({
          change: {
            kind: 'update',
            id: project.id,
            expectedRevision: 1,
            reason: 'Drop a status in use',
            patch: { fields: { statuses: statuses.slice(0, 2) } },
          },
        }),
        /booked/,
      );
      const complete = await store.completeSprint({
        sprintId: sprint.id,
        unfinishedTo: 'backlog',
        reason: 'End',
      });
      assert.deepEqual(complete.completed && complete.movedTaskIds, [acme.id]);
      await store.close();
    });

    // ----------------------------------------------------------- Knowledge Hubs

    if (options.hubs !== false) {
      const hubOf = (record: MemoryRecord, values: Partial<MemoryHub> = {}): MemoryHub => ({
        workspaceId: record.workspaceId,
        recordId: record.id,
        slug: null,
        displayOrder: 0,
        addedAt: at(500),
        addedByAgentConnectionId: null,
        addedByUserId: null,
        addedByName: 'Claude',
        ...values,
      });

      test('stores several hubs per workspace and lists them in order', async (context) => {
        const { backend, workspaceId, insert } = context;
        assert.equal(typeof backend.getHub, 'function', 'the backend has no getHub');
        assert.equal(typeof backend.upsertHub, 'function', 'the backend has no upsertHub');
        assert.equal(typeof backend.deleteHub, 'function', 'the backend has no deleteHub');
        assert.equal(typeof backend.listHubs, 'function', 'the backend has no listHubs');
        assert.deepEqual(await backend.listHubs!(workspaceId), []);

        const first = await insert({ title: 'Company' });
        const second = await insert({ title: 'Product' });
        const third = await insert({ title: 'Brand' });
        const hubs = [
          hubOf(first, {
            displayOrder: 2,
            slug: 'company',
            addedAt: at(501),
            addedByAgentConnectionId: context.agentId,
          }),
          hubOf(second, { displayOrder: 1, addedAt: at(503) }),
          hubOf(third, { displayOrder: 1, addedAt: at(502), slug: 'brand' }),
        ];
        await backend.transaction(workspaceId, async (tx) => {
          for (const hub of hubs) await tx.upsertHub!(hub);
        });

        assert.deepEqual(
          (await backend.listHubs!(workspaceId)).map(normalizeHub),
          [hubs[2]!, hubs[1]!, hubs[0]!].map(normalizeHub),
        );
        assert.deepEqual(normalizeHub(await backend.getHub!(workspaceId, first.id)), hubs[0]);
        assert.equal(await backend.getHub!(workspaceId, randomUUID()), null);
      });

      test('replaces a hub on upsert and removes it on delete', async (context) => {
        const { backend, workspaceId, insert } = context;
        const record = await insert();
        const other = await insert();
        await backend.transaction(workspaceId, async (tx) => {
          await tx.upsertHub!(hubOf(record, { slug: 'company', displayOrder: 3 }));
          await tx.upsertHub!(hubOf(other, { displayOrder: 4 }));
          await tx.upsertHub!(hubOf(record, { slug: null, displayOrder: 7, addedAt: at(600) }));
        });
        const stored = await backend.getHub!(workspaceId, record.id);
        assert.equal(stored!.slug, null);
        assert.equal(stored!.displayOrder, 7);
        assert.equal(stored!.addedAt.getTime(), at(600).getTime());
        assert.equal((await backend.listHubs!(workspaceId)).length, 2);

        await backend.transaction(workspaceId, async (tx) => {
          await tx.deleteHub!(workspaceId, record.id);
          // A missing row is not an error.
          await tx.deleteHub!(workspaceId, record.id);
        });
        assert.equal(await backend.getHub!(workspaceId, record.id), null);
        assert.deepEqual(
          (await backend.listHubs!(workspaceId)).map((hub) => hub.recordId),
          [other.id],
        );
      });

      test('keeps hubs inside their workspace and rolls them back with the transaction', async (context) => {
        const { backend, workspaceId, otherWorkspaceId, insert } = context;
        const mine = await insert();
        const theirs = await insert({ workspaceId: otherWorkspaceId, number: 9001 });
        await backend.transaction(workspaceId, async (tx) => {
          await tx.upsertHub!(hubOf(mine, { slug: 'company' }));
        });
        await backend.transaction(otherWorkspaceId, async (tx) => {
          // The same slug is free in another workspace.
          await tx.upsertHub!(hubOf(theirs, { slug: 'company' }));
        });
        assert.deepEqual(
          (await backend.listHubs!(workspaceId)).map((hub) => hub.recordId),
          [mine.id],
        );
        assert.equal(await backend.getHub!(otherWorkspaceId, mine.id), null);
        assert.equal(await backend.getHub!(workspaceId, theirs.id), null);

        const extra = await insert();
        await assert.rejects(
          backend.transaction(workspaceId, async (tx) => {
            await tx.upsertHub!(hubOf(extra));
            await tx.deleteHub!(workspaceId, mine.id);
            throw new Error('roll back');
          }),
          /roll back/,
        );
        assert.deepEqual(
          (await backend.listHubs!(workspaceId)).map((hub) => hub.recordId),
          [mine.id],
        );
      });

      test('runs the engine hub flow: add, reorder, archive, remove', async ({
        backend,
        workspaceId,
      }) => {
        const store = new LocalMemoryStore(backend, { workspaceId });
        const company = await store.commitChange({
          change: { kind: 'create', type: 'note', title: 'Company', body: 'Who we are.' },
        });
        const product = await store.commitChange({
          change: { kind: 'create', type: 'note', title: 'Product' },
        });
        assert.equal(
          (await store.addHub({ id: company.record.id, slug: 'company' })).created,
          true,
        );
        assert.equal((await store.addHub({ id: product.record.id })).hub.displayOrder, 1);
        const moved = await store.addHub({ id: product.record.id, displayOrder: 0 });
        assert.equal(moved.created, false);
        await store.addHub({ id: company.record.id, displayOrder: 5 });
        assert.deepEqual(
          (await store.listHubs()).map((entry) => entry.record.title),
          ['Product', 'Company'],
        );
        assert.equal((await store.getRecord(company.record.id)).hub?.slug, 'company');

        await store.commitChange({
          change: { kind: 'archive', id: company.record.id, reason: 'Out of date' },
        });
        assert.deepEqual(
          (await store.listHubs()).map((entry) => entry.record.title),
          ['Product'],
        );
        assert.equal((await store.listHubs({ includeArchived: true })).length, 2);
        await store.commitChange({
          change: { kind: 'unarchive', id: company.record.id, reason: 'Still right' },
        });
        assert.equal((await store.listHubs()).length, 2);

        await store.removeHub({ id: product.record.id });
        assert.equal((await store.getRecord(product.record.id)).hub ?? null, null);
        assert.deepEqual(
          (await store.listHubs()).map((entry) => entry.record.title),
          ['Company'],
        );
      });

      test('lists active work, and finds Knowledge that no hub links to', async ({
        backend,
        workspaceId,
      }) => {
        const store = new LocalMemoryStore(backend, { workspaceId });
        const create = async (
          type: 'project' | 'note' | 'decision',
          title: string,
          status?: string,
        ) =>
          (
            await store.commitChange({
              change: { kind: 'create', type, title, ...(status ? { status } : {}) },
            })
          ).record;
        const open = await create('project', 'Open', 'active');
        const planned = await create('project', 'Planned', 'planned');
        const everyone = await store.createSprint({ name: 'Everyone' });
        const inOpen = await store.createSprint({ projectId: open.id, name: 'Build' });
        await store.createSprint({ projectId: planned.id, name: 'Later' });
        await store.startSprint({ sprintId: inOpen.id });
        await store.startSprint({ sprintId: everyone.id });
        const work = await listActiveWork(store);
        assert.deepEqual(
          work.active_projects.map((project) => project.title),
          ['Open'],
        );
        assert.deepEqual(
          work.current_sprints.map((sprint) => [sprint.name, sprint.project?.title ?? null]),
          [
            ['Everyone', null],
            ['Build', 'Open'],
          ],
        );

        const hub = await create('note', 'Company');
        const decision = await create('decision', 'Ship weekly');
        assert.equal(await hasUnlinkedKnowledge(store, [decision]), false);
        await store.addHub({ id: hub.id });
        assert.equal(await hasUnlinkedKnowledge(store, [decision]), true);
        assert.equal(await hasUnlinkedKnowledge(store, [hub, open]), false);
        await store.commitChange({
          change: { kind: 'link', fromId: hub.id, toId: decision.id, linkType: 'related_to' },
        });
        assert.equal(await hasUnlinkedKnowledge(store, [decision]), false);
      });

      test('indexes the Knowledge pages linked to a hub', async (c) => {
        const store = new LocalMemoryStore(c.backend, {
          workspaceId: c.workspaceId,
          defaultActor: { agentConnectionId: c.agentId, name: 'Claude' },
        });
        const create = async (
          type: 'project' | 'note' | 'decision',
          title: string,
          tags: string[] = [],
          parentProjectId?: string,
        ) =>
          (
            await store.commitChange({
              change: {
                kind: 'create',
                type,
                title,
                tags,
                ...(parentProjectId ? { parentProjectId } : {}),
              },
            })
          ).record.id;
        const link = async (fromId: string, toId: string) => {
          await store.commitChange({
            change: { kind: 'link', fromId, toId, linkType: 'related_to' },
          });
        };
        const hub = await create('note', 'Company');
        const project = await create('project', 'Launch');
        const pricing = await create('note', 'Pricing', ['sales', 'brand']);
        const voice = await create('decision', 'Voice', ['brand']);
        const about = await create('note', 'About us');
        const old = await create('note', 'Old page', ['legacy']);
        const minutes = await create('note', 'Minutes', ['sales'], project);
        const unlinked = await create('note', 'Unlinked', ['sales']);
        await store.addHub({ id: hub });
        for (const id of [project, pricing, voice, about, old, minutes]) await link(hub, id);
        await link(pricing, unlinked);
        await link(pricing, old);
        await store.commitChange({ change: { kind: 'archive', id: old, reason: 'Outdated' } });

        const index = await store.getHubIndex(hub);
        assert.deepEqual(index.totals, { pages: 3, topics: 2, untagged: 1, otherLinked: 2 });
        assert.deepEqual(
          index.byType.map(({ type, pages }) => [type, pages.map((page) => page.id)]),
          [
            ['note', [about, pricing]],
            ['decision', [voice]],
          ],
        );
        assert.deepEqual(
          index.byTopic.map(({ topic, pages }) => [topic, pages.map((page) => page.id)]),
          [
            ['brand', [pricing, voice]],
            ['sales', [pricing]],
            [null, [about]],
          ],
        );
        const linksOf = (pages: MemoryHubIndex) =>
          pages.byTopic[0]!.pages.find((page) => page.id === pricing)!.links;
        assert.deepEqual(linksOf(index), { inbound: 2, outbound: 2, total: 2 });
        const all = await store.getHubIndex(hub, { includeArchived: true });
        assert.equal(all.totals.pages, 4);
        assert.deepEqual(linksOf(all), { inbound: 3, outbound: 3, total: 3 });

        await assert.rejects(
          store.getHubIndex(pricing),
          (error: unknown) => error instanceof MemoryError && error.code === 'validation_failed',
        );
        await assert.rejects(
          store.getHubIndex(hub, {}, { workspaceId: c.otherWorkspaceId }),
          (error: unknown) => error instanceof MemoryError && error.code === 'not_found',
        );
      });

      test('separates hubs from other records in search, summary and urls', async (c) => {
        const base = 'https://unisoul.example';
        const store = new LocalMemoryStore(c.backend, {
          workspaceId: c.workspaceId,
          defaultActor: { agentConnectionId: c.agentId, name: 'Claude' },
          webBaseUrl: base,
        });
        const create = async (
          type: 'project' | 'task' | 'note',
          title: string,
          parentProjectId?: string,
        ) =>
          (
            await store.commitChange({
              change: {
                kind: 'create',
                type,
                title,
                ...(parentProjectId ? { parentProjectId } : {}),
              },
            })
          ).record;
        const project = await create('project', 'Launch');
        const plainTask = await create('task', 'Launch page', project.id);
        const hubTask = await create('task', 'Launch guide', project.id);
        // Hubs and other notes alternate, so an after-the-fact filter would
        // give short pages.
        const hubs = new Set([hubTask.id]);
        const plain = new Set([project.id, plainTask.id]);
        for (let index = 0; index < 4; index += 1) {
          hubs.add((await create('note', `Launch hub ${index}`)).id);
          plain.add((await create('note', `Launch note ${index}`)).id);
        }
        for (const id of hubs) await store.addHub({ id });

        const walk = async (search: MemorySearchOptions) => {
          const ids: string[] = [];
          let cursor: string | null = null;
          do {
            const page = await store.search({ ...search, limit: 2, cursor });
            assert.equal(page.items.length === 2 || page.nextCursor === null, true);
            for (const { record, isCompanyHub } of page.items) {
              ids.push(record.id);
              assert.equal(isCompanyHub, hubs.has(record.id));
              const section = isCompanyHub ? 'knowledge' : 'memory';
              assert.equal(record.url, `${base}/my-anything/${section}/${record.id}`);
            }
            cursor = page.nextCursor;
          } while (cursor);
          assert.equal(new Set(ids).size, ids.length);
          return ids.sort();
        };
        for (const search of [{}, { query: 'launch' }, { sort: 'priority' as const }]) {
          assert.deepEqual(await walk({ ...search, hub: 'only' }), [...hubs].sort());
          assert.deepEqual(await walk({ ...search, hub: 'exclude' }), [...plain].sort());
          assert.deepEqual(await walk(search), [...hubs, ...plain].sort());
        }
        assert.deepEqual(await walk({ projectId: project.id, hub: 'exclude' }), [plainTask.id]);
        assert.deepEqual(await walk({ projectId: project.id, hub: 'only' }), [hubTask.id]);

        const all = await store.getSummary();
        assert.deepEqual([all.total, all.byType.note, all.projects[0]!.taskCount], [11, 8, 2]);
        const without = await store.getSummary({ hub: 'exclude' });
        assert.deepEqual(
          [without.total, without.byType.note, without.byStatus.note.active],
          [6, 4, 4],
        );
        assert.deepEqual(
          without.projects.map((item) => [item.id, item.taskCount]),
          [[project.id, 1]],
        );
        const only = await store.getSummary({ hub: 'only' });
        assert.deepEqual([only.total, only.byType.note, only.byType.task], [5, 4, 1]);
        assert.deepEqual(only.projects, []);

        const wrong = { hub: 'include' } as unknown as { hub: 'only' };
        for (const call of [() => store.search(wrong), () => store.getSummary(wrong)]) {
          await assert.rejects(
            call(),
            (error: unknown) =>
              error instanceof MemoryError &&
              error.code === 'validation_failed' &&
              error.details.field === 'hub',
          );
        }

        // An archived hub is still a hub wherever archived records show.
        await store.commitChange({
          change: { kind: 'archive', id: hubTask.id, reason: 'Out of date' },
        });
        assert.equal((await walk({ hub: 'only' })).includes(hubTask.id), false);
        assert.equal(
          (await walk({ hub: 'only', includeArchived: true })).includes(hubTask.id),
          true,
        );
        assert.equal(
          (await walk({ hub: 'exclude', includeArchived: true })).includes(hubTask.id),
          false,
        );
        assert.equal((await store.getSummary({ hub: 'only' })).total, 4);
        assert.equal((await store.getSummary({ hub: 'only', includeArchived: true })).total, 5);
        assert.equal((await store.getSummary({ hub: 'exclude', includeArchived: true })).total, 6);
      });
    }

    // -------------------------------------------------------------------- Files

    if (options.files !== false) {
      let made = 0;
      const fileOf = (c: Context, values: Partial<WorkspaceFile> = {}): WorkspaceFile => {
        made += 1;
        return {
          id: randomUUID(),
          workspaceId: c.workspaceId,
          storageKind: 'uploaded',
          filename: `file-${made}.txt`,
          mimeType: 'text/plain',
          sizeBytes: 5,
          sha256: blobSha256(Buffer.from(`file ${made}`)),
          sourceUrl: null,
          hostProvider: null,
          hostLocation: null,
          externalId: null,
          title: null,
          summary: null,
          tags: [],
          createdAt: at(made),
          createdByAgentConnectionId: c.agentId,
          createdByName: 'Claude',
          createdByUserId: null,
          archivedAt: null,
          archivedByAgentConnectionId: null,
          archivedByName: null,
          archivedByUserId: null,
          archivedReason: null,
          ...values,
        };
      };
      const externalOf = (c: Context, values: Partial<WorkspaceFile> = {}): WorkspaceFile =>
        fileOf(c, {
          storageKind: 'external',
          sizeBytes: null,
          sha256: null,
          hostLocation: 'Shared Drive / Decks',
          ...values,
        });
      const citationOf = (
        record: MemoryRecord,
        file: WorkspaceFile,
        values: Partial<FileCitation> = {},
      ): FileCitation => ({
        id: randomUUID(),
        workspaceId: record.workspaceId,
        recordId: record.id,
        fileId: file.id,
        origin: 'cited',
        reason: 'p. 2',
        createdAt: at(600),
        createdByAgentConnectionId: null,
        createdByName: 'Claude',
        createdByUserId: null,
        removedAt: null,
        removedByAgentConnectionId: null,
        removedByName: null,
        removedByUserId: null,
        removedReason: null,
        ...values,
      });
      const normalizeFile = (file: WorkspaceFile | null) =>
        file && {
          ...file,
          createdByUserId: file.createdByUserId ?? null,
          archivedByUserId: file.archivedByUserId ?? null,
        };
      const normalizeCitation = (citation: FileCitation) => ({
        ...citation,
        createdByUserId: citation.createdByUserId ?? null,
        removedByUserId: citation.removedByUserId ?? null,
      });
      const insertFiles = (c: Context, files: WorkspaceFile[]) =>
        c.backend.transaction(files[0]!.workspaceId, async (tx) => {
          for (const file of files) await tx.insertFile!(file);
        });

      test('stores Files and changes only their archive columns', async (c) => {
        const { backend, workspaceId, otherWorkspaceId } = c;
        for (const method of [
          'getFile',
          'getFileByHash',
          'insertFile',
          'setFileArchive',
          'findFiles',
          'insertFileCitation',
          'updateFileCitation',
          'listFileCitations',
        ] as const) {
          assert.equal(typeof backend[method], 'function', `the backend has no ${method}`);
        }
        const file = fileOf(c, {
          filename: 'Café plan.csv',
          mimeType: 'text/csv',
          sizeBytes: 26_214_400,
          sourceUrl: 'https://example.com/plan.csv',
          title: 'Plan',
          summary: 'Line one\nLine two',
          tags: ['alpha', 'beta'],
        });
        await insertFiles(c, [file]);
        assert.deepEqual(normalizeFile(await backend.getFile!(workspaceId, file.id)), file);
        assert.deepEqual(
          normalizeFile(await backend.getFileByHash!(workspaceId, file.sha256!)),
          file,
        );
        assert.equal(await backend.getFile!(otherWorkspaceId, file.id), null);
        assert.equal(await backend.getFileByHash!(otherWorkspaceId, file.sha256!), null);
        assert.equal(await backend.getFile!(workspaceId, randomUUID()), null);

        const archive = {
          archivedAt: at(700),
          archivedByAgentConnectionId: c.agentId,
          archivedByName: 'Claude',
          archivedByUserId: null,
          archivedReason: 'Old',
        };
        const setArchive = (ws: string, values: typeof archive | Record<string, null>) =>
          backend.transaction(ws, async (tx) => {
            // A whole File with other details: they must not be written.
            const next = { ...fileOf(c, { filename: 'other.txt' }), ...values };
            await tx.setFileArchive!(ws, file.id, next);
          });
        await setArchive(otherWorkspaceId, archive);
        assert.deepEqual(normalizeFile(await backend.getFile!(workspaceId, file.id)), file);
        await setArchive(workspaceId, archive);
        assert.deepEqual(normalizeFile(await backend.getFile!(workspaceId, file.id)), {
          ...file,
          ...archive,
        });
        await setArchive(workspaceId, {
          archivedAt: null,
          archivedByAgentConnectionId: null,
          archivedByName: null,
          archivedReason: null,
        });
        assert.deepEqual(normalizeFile(await backend.getFile!(workspaceId, file.id)), file);
      });

      test('keeps one File per hash in a workspace, and rolls Files back', async (c) => {
        const file = fileOf(c);
        await insertFiles(c, [file]);
        await assert.rejects(insertFiles(c, [fileOf(c, { sha256: file.sha256 })]));
        await insertFiles(c, [
          fileOf(c, {
            sha256: file.sha256,
            workspaceId: c.otherWorkspaceId,
            createdByAgentConnectionId: null,
          }),
        ]);
        const lost = fileOf(c);
        await assert.rejects(
          c.backend.transaction(c.workspaceId, async (tx) => {
            await tx.insertFile!(lost);
            throw new Error('stop');
          }),
          /stop/,
        );
        assert.equal(await c.backend.getFile!(c.workspaceId, lost.id), null);
      });

      test('finds Files the way fileMatches defines, newest first', async (c) => {
        const same = at(900);
        const files = [
          fileOf(c, { filename: 'Report.pdf', mimeType: 'application/pdf', tags: ['q3'] }),
          fileOf(c, { title: 'ÉTUDE of churn', tags: ['q3', 'churn'], createdAt: same }),
          fileOf(c, { summary: '100% of_users', createdAt: same }),
          fileOf(c, { sourceUrl: 'https://example.com/Report', createdAt: same }),
          fileOf(c, { mimeType: 'image/png', archivedAt: at(901), archivedByName: 'Claude' }),
        ];
        await insertFiles(c, files);
        await insertFiles(c, [
          fileOf(c, { workspaceId: c.otherWorkspaceId, createdByAgentConnectionId: null }),
        ]);
        const order = (left: WorkspaceFile, right: WorkspaceFile) =>
          right.createdAt.getTime() - left.createdAt.getTime() || (left.id < right.id ? 1 : -1);
        const finds: FileFind[] = [
          {},
          { includeArchived: true },
          { limit: 2 },
          { tag: 'q3' },
          { tag: 'q3', limit: 1 },
          { tag: 'q' },
          { mimeType: 'text/plain' },
          { mimeType: 'image/*', includeArchived: true },
          { terms: ['report'] },
          { terms: ['étude', 'churn'] },
          // Wildcards of a database's LIKE are ordinary characters here.
          { terms: ['0% of_u'] },
          { terms: ['%'] },
          { ids: [files[0]!.id, files[4]!.id, randomUUID()], includeArchived: true },
          { ids: [] },
          ...files.map((after) => ({ after, includeArchived: true })),
          { after: files[2]!, limit: 1, terms: ['e'] },
        ];
        for (const find of finds) {
          assert.deepEqual(
            (await c.backend.findFiles!(c.workspaceId, find)).map(({ id }) => id),
            files
              .filter((file) => fileMatches(file, find))
              .sort(order)
              .slice(0, find.limit)
              .map(({ id }) => id),
            JSON.stringify(find),
          );
        }
      });

      if (options.externalFiles !== false) {
        test('stores external Files, one per address in a workspace', async (c) => {
          const { backend, workspaceId, otherWorkspaceId } = c;
          assert.equal(
            typeof backend.getExternalFileByUrl,
            'function',
            'the backend has no getExternalFileByUrl',
          );
          const sourceUrl = 'HTTPS://Docs.Example.com:443/d/AbC/?tab=1#top';
          const file = externalOf(c, {
            sourceUrl,
            hostProvider: 'google_drive',
            externalId: 'AbC',
          });
          const key = externalFileUrlKey(file)!;
          assert.equal(key, 'https://docs.example.com/d/AbC?tab=1');
          // The same address on an uploaded File is no conflict, and is not found by it.
          const uploaded = fileOf(c, {
            sourceUrl,
            hostProvider: 'web',
            hostLocation: '~/Documents',
            externalId: 'x',
          });
          await insertFiles(c, [uploaded, file]);
          for (const stored of [uploaded, file]) {
            assert.deepEqual(normalizeFile(await backend.getFile!(workspaceId, stored.id)), stored);
          }
          assert.deepEqual(
            normalizeFile(await backend.getExternalFileByUrl!(workspaceId, key)),
            file,
          );
          assert.equal(await backend.getExternalFileByUrl!(otherWorkspaceId, key), null);
          await assert.rejects(
            insertFiles(c, [externalOf(c, { sourceUrl: 'https://docs.example.com/d/AbC?tab=1' })]),
          );
          // Without an address nothing is unique, and neither is a missing hash.
          const places = [
            externalOf(c, { hostProvider: 'local', hostLocation: '~/deck.key' }),
            externalOf(c, { hostProvider: 'local', hostLocation: '~/deck.key' }),
          ];
          await insertFiles(c, places);
          await insertFiles(c, [
            externalOf(c, {
              sourceUrl,
              workspaceId: otherWorkspaceId,
              createdByAgentConnectionId: null,
            }),
          ]);

          const all = [uploaded, file, ...places];
          const finds: FileFind[] = [
            { storageKind: 'external' },
            { storageKind: 'uploaded' },
            { storageKind: 'external', limit: 1 },
            { hostProvider: 'local' },
            { hostProvider: 'local', storageKind: 'uploaded' },
            { hostProvider: 'loc' },
            { terms: ['google_drive'] },
            { terms: ['documents'] },
            { terms: ['abc', 'decks'], storageKind: 'external' },
          ];
          for (const find of finds) {
            assert.deepEqual(
              (await backend.findFiles!(workspaceId, find)).map(({ id }) => id),
              all
                .filter((item) => fileMatches(item, find))
                .reverse()
                .slice(0, find.limit)
                .map(({ id }) => id),
              JSON.stringify(find),
            );
          }
        });

        test('links, cites and archives an external File on the engine', async (c) => {
          // No blob store: an external File never needs one.
          const store = new LocalMemoryStore(c.backend, {
            workspaceId: c.workspaceId,
            defaultActor: { name: 'Claude', agentConnectionId: c.agentId },
          });
          const input = { filename: 'Deck', sourceUrl: 'https://drive.google.com/file/d/1a/view' };
          const linked = await Promise.all([store.linkFile(input), store.linkFile(input)]);
          assert.deepEqual(linked.map(({ created }) => created).sort(), [false, true]);
          const { file } = linked[0]!;
          assert.equal(file.id, linked[1]!.file.id);
          assert.equal(file.hostProvider, 'google_drive');
          await assert.rejects(
            store.getFileContent(file.id),
            (error: unknown) => error instanceof MemoryError && error.code === 'file_external',
          );
          const note = await store.commitChange({
            change: { kind: 'create', type: 'note', title: 'Pitch' },
          });
          await store.citeFile({ recordId: note.record.id, fileId: file.id });
          await store.archiveFile({ fileId: file.id, reason: 'Old' });
          assert.equal((await store.linkFile(input)).file.archivedReason, 'Old');
          assert.equal((await store.listFileCitations(file.id)).total, 1);
          assert.equal((await store.lint()).counts.broken_citation, 1);
        });
      }

      test('stores citations and lists them from either end', async (c) => {
        const { backend, workspaceId, otherWorkspaceId } = c;
        const [one, two] = [await c.insert(), await c.insert()];
        const [report, data] = [fileOf(c), fileOf(c)];
        await insertFiles(c, [report, data]);
        const add = (citation: FileCitation) =>
          backend.transaction(citation.workspaceId, async (tx) => {
            await tx.insertFileCitation!(citation);
          });
        const list = async (query?: Parameters<NonNullable<typeof backend.listFileCitations>>[1]) =>
          (await backend.listFileCitations!(workspaceId, query)).map(normalizeCitation);
        const later = citationOf(one!, report!, {
          createdAt: at(602),
          createdByAgentConnectionId: c.agentId,
        });
        const first = citationOf(two!, report!, { createdAt: at(601), origin: 'source_field' });
        const other = citationOf(one!, data!, { createdAt: at(603), reason: null });
        for (const citation of [later, first, other]) await add(citation);
        assert.deepEqual(await list(), [first, later, other]);
        assert.deepEqual(await list({ fileId: report!.id }), [first, later]);
        assert.deepEqual(await list({ recordId: one!.id }), [later, other]);
        assert.deepEqual(await list({ recordId: one!.id, fileId: data!.id }), [other]);
        assert.deepEqual(await backend.listFileCitations!(otherWorkspaceId), []);

        // One active citation per pair; a removed one leaves room for another.
        await assert.rejects(add(citationOf(one!, report!)));
        await assert.rejects(add(citationOf(one!, fileOf(c))));
        const removed = {
          ...later,
          removedAt: at(604),
          removedByName: 'Claude',
          removedReason: 'Wrong file',
        };
        await backend.transaction(workspaceId, async (tx) => {
          await tx.updateFileCitation!(removed);
        });
        assert.deepEqual(await list({ fileId: report!.id }), [first]);
        assert.deepEqual(await list({ fileId: report!.id, activeOnly: false }), [first, removed]);
        await add(citationOf(one!, report!, { createdAt: at(605) }));
        assert.equal((await list({ fileId: report!.id })).length, 2);
      });

      test('runs Files and citations end to end on the engine', async (c) => {
        const store = new LocalMemoryStore(c.backend, {
          workspaceId: c.workspaceId,
          defaultActor: { name: 'Claude', agentConnectionId: c.agentId },
          blobs: new MemoryBlobStore(),
        });
        const input = { filename: 'notes.md', mimeType: 'text/markdown', content: '# Notes' };
        const added = await Promise.all([store.addFile(input), store.addFile(input)]);
        assert.deepEqual(added.map(({ created }) => created).sort(), [false, true]);
        const { file } = added[0]!;
        assert.equal(file.id, added[1]!.file.id);
        assert.equal((await store.getFileText(file.id)).text, '# Notes');
        const source = await store.commitChange({
          change: {
            kind: 'create',
            type: 'source',
            title: 'Meeting notes',
            fields: { file_id: file.id },
          },
        });
        const [cited] = await store.listRecordFiles(source.record.id);
        assert.equal(cited!.citation.origin, 'source_field');
        await store.archiveFile({ fileId: file.id, reason: 'Old' });
        assert.deepEqual((await store.listFiles()).items, []);
        assert.equal((await store.listFileCitations(file.id)).total, 1);
        assert.equal((await store.lint()).counts.broken_citation, 1);
      });
    }
  });
}

export interface BlobStoreConformanceOptions {
  /** Shown in test names. */
  name: string;
  /** A store for one test. Every test uses its own workspace ids. */
  make: () => Awaitable<BlobStore>;
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void>) => void;
}

/** Register the conformance tests for one BlobStore. */
export function runBlobStoreConformance(options: BlobStoreConformanceOptions): void {
  const { describe, it } = options;
  const bytes = Uint8Array.from([0, 255, 13, 10, 128, 0]);
  const refOf = (content: Uint8Array) => ({
    workspaceId: randomUUID(),
    sha256: blobSha256(content),
  });
  const same = (left: Uint8Array | null, right: Uint8Array) =>
    assert.deepEqual(left && [...left], [...right]);

  describe(`blob store conformance (${options.name})`, () => {
    it('returns the bytes it was given, and copies of them', async () => {
      const store = await options.make();
      const ref = refOf(bytes);
      assert.equal(await store.get(ref), null);
      assert.equal(await store.has(ref), false);
      const given = Uint8Array.from(bytes);
      await store.put(ref, given);
      given.fill(7);
      const read = (await store.get(ref))!;
      same(read, bytes);
      read.fill(7);
      same(await store.get(ref), bytes);
      assert.equal(await store.has(ref), true);
    });

    it('takes the same blob again, also at the same time', async () => {
      const store = await options.make();
      const ref = refOf(bytes);
      await Promise.all([store.put(ref, bytes), store.put(ref, bytes), store.put(ref, bytes)]);
      await store.put(ref, bytes);
      same(await store.get(ref), bytes);
    });

    it('keeps workspaces apart', async () => {
      const store = await options.make();
      const ref = refOf(bytes);
      await store.put(ref, bytes);
      const other = { ...ref, workspaceId: randomUUID() };
      assert.equal(await store.has(other), false);
      assert.equal(await store.get(other), null);
    });

    it('refuses bytes that do not match the address, and addresses that are not one', async () => {
      const store = await options.make();
      const ref = refOf(bytes);
      await assert.rejects(async () => store.put(ref, Uint8Array.from([1])));
      assert.equal(await store.has(ref), false);
      for (const bad of [
        { ...ref, workspaceId: '..' },
        { ...ref, sha256: '../../etc/passwd' },
        { ...ref, sha256: ref.sha256.toUpperCase() + '/' },
      ]) {
        await assert.rejects(async () => store.put(bad, bytes));
        await assert.rejects(async () => store.get(bad));
        await assert.rejects(async () => store.has(bad));
      }
    });

    it('deletes a blob, when it can delete', async () => {
      const store = await options.make();
      if (!store.delete) return;
      const ref = refOf(bytes);
      await store.put(ref, bytes);
      await store.delete(ref);
      await store.delete(ref);
      assert.equal(await store.has(ref), false);
      assert.equal(await store.get(ref), null);
    });
  });
}
