/**
 * The storage primitives the memory engine runs on. A backend only stores and
 * loads rows; every rule (validation, revisions, link rules, sprints) lives in
 * the engine so the SQLite and in-memory stores behave the same.
 *
 * Backends are synchronous: both local backends are, and `transaction` gives the
 * engine all-or-nothing writes. A hosted store on an async database implements
 * `MemoryStore` directly instead of this interface.
 */
import type {
  MemoryLink,
  MemoryLinkType,
  MemoryRecord,
  MemoryRecordType,
  MemoryRevision,
  MemorySprint,
} from './types.js';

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

export interface MemoryBackend {
  /** Run `fn` atomically. A throw rolls back every write it made. */
  transaction<T>(fn: () => T): T;

  getRecord(workspaceId: string, id: string): MemoryRecord | null;
  /** The record with this workspace number, archived included. */
  getRecordByNumber(workspaceId: string, number: number): MemoryRecord | null;
  /**
   * The next record number for the workspace, allocated inside the current
   * write transaction so two writers never get the same one.
   */
  allocateRecordNumber(workspaceId: string): number;
  insertRecord(record: MemoryRecord): void;
  /** Replace the stored record with the same id. */
  updateRecord(record: MemoryRecord): void;
  listRecords(workspaceId: string, query?: RecordQuery): MemoryRecord[];
  /**
   * Full-text search over title and body. Returns record id to relevance
   * (higher is better) for every match in the workspace, archived included.
   */
  textSearch(workspaceId: string, query: string): Map<string, number>;

  insertRevision(workspaceId: string, revision: MemoryRevision): void;
  /** Revisions of one record, newest first. */
  listRevisions(workspaceId: string, recordId: string): MemoryRevision[];
  /** Distinct Agents (connection id and latest name) that wrote a revision in the workspace. */
  listRevisionAgents(workspaceId: string): Array<{ agentConnectionId: string; name: string }>;

  insertLink(link: MemoryLink): void;
  updateLink(link: MemoryLink): void;
  listLinks(workspaceId: string, query?: LinkQuery): MemoryLink[];

  getSprint(workspaceId: string, id: string): MemorySprint | null;
  insertSprint(sprint: MemorySprint): void;
  updateSprint(sprint: MemorySprint): void;
  /** Sprints by position, then creation time, then id. */
  listSprints(workspaceId: string, query?: SprintQuery): MemorySprint[];

  /** Release resources. Optional. */
  close?(): void;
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
