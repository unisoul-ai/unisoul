/**
 * The storage primitives the memory engine runs on. A backend only stores and
 * loads rows; every rule (validation, revisions, link rules, sprints) lives in
 * the engine, so every backend behaves the same.
 *
 * A method may answer synchronously or with a promise. The SQLite and in-memory
 * backends answer synchronously; a backend on a networked database (Postgres)
 * returns promises. `runMemoryBackendConformance` checks a backend against
 * this contract.
 */
import type {
  MemoryHub,
  MemoryLink,
  MemoryLinkType,
  MemoryRecord,
  MemoryRecordType,
  MemoryRevision,
  MemorySprint,
} from './types.js';
import type {
  FileCitation,
  FileCitationQuery,
  FileFind,
  WorkspaceFile,
  WorkspaceFileArchive,
} from './files.js';
import type { RecordFind } from './record-filter.js';

export interface RecordQuery {
  type?: MemoryRecordType;
  includeArchived?: boolean;
  /** Only these ids. */
  ids?: readonly string[];
  /** Only records in this sprint. */
  sprintId?: string;
}

export interface LinkQuery {
  fromId?: string;
  toId?: string;
  /** Either end. */
  eitherId?: string;
  linkType?: MemoryLinkType;
  /** Default true: only links that were not removed. */
  activeOnly?: boolean;
}

export interface SprintQuery {
  /** A project's sprints; null for workspace sprints; undefined for every sprint. */
  projectId?: string | null;
  includeArchived?: boolean;
}

export interface MemoryRecordSummary {
  counts: Array<{ type: MemoryRecordType; status: string; count: number }>;
  /** Unsorted. */
  projects: Array<{
    id: string;
    title: string;
    status: string;
    archived: boolean;
    taskCount: number;
  }>;
}

export interface MemoryAssigneeUsage {
  kind: 'member' | 'agent' | 'text';
  /** Member or Agent connection id; absent for text. */
  id?: string;
  name: string;
  openTaskCount: number;
}

/** A value, or a promise of it. */
export type Awaitable<T> = T | Promise<T>;

/**
 * How the engine may call a backend.
 * - `serial` (the default): one connection or one process-local state. The
 *   store runs one operation at a time, reads included, so no read sees another
 *   call's uncommitted writes.
 * - `concurrent`: the backend isolates transactions itself (for example one
 *   database connection per transaction), so operations may overlap.
 */
export type MemoryBackendConcurrency = 'serial' | 'concurrent';

export interface MemoryBackend {
  /** Defaults to `serial`. */
  readonly concurrency?: MemoryBackendConcurrency;

  /**
   * Run `fn` atomically against `tx`, which the engine uses for every read and
   * write of the change. A throw (or rejection) rolls back every write it made.
   *
   * On a `concurrent` backend, writes to one workspace must be serialized:
   * while one transaction for a workspace runs, another for the same workspace
   * waits (a write lock or a per-workspace advisory lock). The engine checks
   * rules (expected revision, key taken, one active sprint, no depends_on
   * cycle, record numbers) by reading then writing, which is only safe because
   * of it. On a `serial` backend the engine never overlaps transactions.
   */
  transaction<T>(workspaceId: string, fn: (tx: MemoryBackend) => Promise<T>): Promise<T>;

  getRecord(workspaceId: string, id: string): Awaitable<MemoryRecord | null>;
  /** The record with this workspace number, archived included. */
  getRecordByNumber(workspaceId: string, number: number): Awaitable<MemoryRecord | null>;
  /**
   * The next record number for the workspace, allocated inside the current
   * write transaction so two writers never get the same one.
   */
  allocateRecordNumber(workspaceId: string): Awaitable<number>;
  insertRecord(record: MemoryRecord): Awaitable<void>;
  /** Replace the stored record with the same id. */
  updateRecord(record: MemoryRecord): Awaitable<void>;
  /** In any order: the engine sorts. */
  listRecords(workspaceId: string, query?: RecordQuery): Awaitable<MemoryRecord[]>;
  /**
   * Full-text search over title and body. Returns record id to relevance
   * (higher is better) for every match in the workspace, archived included.
   */
  textSearch(workspaceId: string, query: string): Awaitable<Map<string, number>>;

  insertRevision(workspaceId: string, revision: MemoryRevision): Awaitable<void>;
  /** Revisions of one record, newest first. */
  listRevisions(workspaceId: string, recordId: string): Awaitable<MemoryRevision[]>;
  /** Distinct Agents (connection id and latest name) that wrote a revision in the workspace. */
  listRevisionAgents(
    workspaceId: string,
  ): Awaitable<Array<{ agentConnectionId: string; name: string }>>;

  insertLink(link: MemoryLink): Awaitable<void>;
  updateLink(link: MemoryLink): Awaitable<void>;
  /** Oldest first: creation time, then id. */
  listLinks(workspaceId: string, query?: LinkQuery): Awaitable<MemoryLink[]>;

  getSprint(workspaceId: string, id: string): Awaitable<MemorySprint | null>;
  insertSprint(sprint: MemorySprint): Awaitable<void>;
  updateSprint(sprint: MemorySprint): Awaitable<void>;
  /** Sprints by position, then creation time, then id. Archived ones only with includeArchived. */
  listSprints(workspaceId: string, query?: SprintQuery): Awaitable<MemorySprint[]>;

  // Optional queries. A backend on a database implements them so reads that
  // cover a workspace filter and count in the database; the engine falls back
  // to the methods above when they are missing. The conformance suite checks
  // that both give the same answers.

  /**
   * The records matching `find.filter`, in `find.sort` order, after
   * `find.after`, at most `find.limit`. Exact: every condition applies.
   */
  findRecords?(workspaceId: string, find: RecordFind): Awaitable<MemoryRecord[]>;
  /**
   * Record counts by type and status, and each project with the number of
   * tasks it contains (active `contains` links to tasks counted under the same
   * archive rule). Archived records only with `includeArchived`.
   */
  summarizeRecords?(
    workspaceId: string,
    options: { includeArchived: boolean },
  ): Awaitable<MemoryRecordSummary>;
  /**
   * Assignees in use on tasks that are not archived and have a text
   * `fields.assignee`: one row per member id, per Agent id, and per lowercased
   * name of the rest, with any one of the names in use and the number of those
   * tasks whose status is not finished. Finished depends on the task's project:
   * a status in the `done` category of its `fields.statuses`, or `done` when the
   * project has none (`isFinishedTaskStatus`).
   */
  listAssigneeUsage?(workspaceId: string): Awaitable<MemoryAssigneeUsage[]>;

  /**
   * The records, archived included, whose title or one of whose aliases equals
   * one of `names`. Names come as `memoryNameKey` returns them: NFC, single
   * spaces, trimmed, lower case. It may return more records than match (the
   * engine compares again) but never fewer. Wikilinks resolve through it;
   * without it the engine loads every record of the workspace.
   */
  findRecordsByName?(workspaceId: string, names: readonly string[]): Awaitable<MemoryRecord[]>;

  // Knowledge Hubs. Optional as a group: a backend implements all four or
  // none. Without them the workspace has no hubs and hub writes are refused.
  // The conformance suite checks them unless it is told the backend has none.

  /** The hub row for this record, or null. */
  getHub?(workspaceId: string, recordId: string): Awaitable<MemoryHub | null>;
  /** Insert the hub, or replace the stored one with the same workspace and record. */
  upsertHub?(hub: MemoryHub): Awaitable<void>;
  /** Remove the hub row. A missing row is not an error. */
  deleteHub?(workspaceId: string, recordId: string): Awaitable<void>;
  /**
   * Every hub of the workspace, by display order, then time added, then record
   * id. Hubs whose record is archived are included; the engine hides them.
   */
  listHubs?(workspaceId: string): Awaitable<MemoryHub[]>;

  // Files. Optional as a group, like Knowledge Hubs: a backend implements all
  // eight or none. Rows hold metadata only; the bytes are in a BlobStore. There
  // is deliberately no update: only the archive columns of a File can change.

  getFile?(workspaceId: string, id: string): Awaitable<WorkspaceFile | null>;
  /** The File with these bytes, archived included. At most one per workspace. */
  getFileByHash?(workspaceId: string, sha256: string): Awaitable<WorkspaceFile | null>;
  /**
   * The external File with this address, archived included. At most one per
   * workspace. `normalizedSourceUrl` is what `externalFileUrlKey` gives for the
   * File. Optional apart from the other eight: a backend without it refuses
   * external Files and keeps the rest working.
   */
  getExternalFileByUrl?(
    workspaceId: string,
    normalizedSourceUrl: string,
  ): Awaitable<WorkspaceFile | null>;
  insertFile?(file: WorkspaceFile): Awaitable<void>;
  /** Set or clear the archive columns, and nothing else. */
  setFileArchive?(workspaceId: string, id: string, archive: WorkspaceFileArchive): Awaitable<void>;
  /** The Files matching every condition (`fileMatches`), in `compareFiles` order, at most `limit`. */
  findFiles?(workspaceId: string, find: FileFind): Awaitable<WorkspaceFile[]>;
  insertFileCitation?(citation: FileCitation): Awaitable<void>;
  /** Replace the stored citation with the same id. */
  updateFileCitation?(citation: FileCitation): Awaitable<void>;
  /** Oldest first: creation time, then id. */
  listFileCitations?(workspaceId: string, query?: FileCitationQuery): Awaitable<FileCitation[]>;

  /** Release resources. Optional. */
  close?(): Awaitable<void>;
}

/** The order hubs list in: display order, then time added, then record id. */
export function compareHubs(left: MemoryHub, right: MemoryHub): number {
  if (left.displayOrder !== right.displayOrder) return left.displayOrder - right.displayOrder;
  const added = left.addedAt.getTime() - right.addedAt.getTime();
  if (added !== 0) return added;
  return left.recordId < right.recordId ? -1 : left.recordId > right.recordId ? 1 : 0;
}

export function linkMatches(link: MemoryLink, query: LinkQuery): boolean {
  if (query.activeOnly !== false && link.removedAt !== null) return false;
  if (query.fromId !== undefined && link.fromId !== query.fromId) return false;
  if (query.toId !== undefined && link.toId !== query.toId) return false;
  if (query.linkType !== undefined && link.linkType !== query.linkType) return false;
  if (
    query.eitherId !== undefined &&
    link.fromId !== query.eitherId &&
    link.toId !== query.eitherId
  ) {
    return false;
  }
  return true;
}

export function recordMatches(record: MemoryRecord, query: RecordQuery): boolean {
  if (query.type !== undefined && record.type !== query.type) return false;
  if (!query.includeArchived && record.archivedAt !== null) return false;
  if (query.ids !== undefined && !query.ids.includes(record.id)) return false;
  if (query.sprintId !== undefined && (record.sprintId ?? null) !== query.sprintId) return false;
  return true;
}

export function compareSprints(left: MemorySprint, right: MemorySprint): number {
  if (left.position !== right.position) return left.position - right.position;
  const created = left.createdAt.getTime() - right.createdAt.getTime();
  if (created !== 0) return created;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}
