/**
 * Search filters and sort order the engine can hand to a backend, and the
 * reference implementation in plain JavaScript.
 *
 * A backend on a database implements `MemoryBackend.findRecords` so a search
 * filters, sorts and pages in the database instead of loading a workspace.
 * The engine falls back to `listRecords` and the functions here when a backend
 * leaves it out. `runMemoryBackendConformance` checks that both agree.
 */
import { MEMORY_PRIORITY_SORT_ORDER } from './types.js';
import type { MemoryRecord, MemoryRecordType } from './types.js';

/**
 * Every condition must hold. Conditions that name task fields (priority,
 * assignee, area, backlog) match tasks only. Text compares lowercase and trim
 * the JavaScript way; a database's lower() can differ on non-ASCII letters.
 */
export interface RecordFilter {
  type?: MemoryRecordType;
  /** Default false: archived records are left out. */
  includeArchived?: boolean;
  /** Only these ids. An empty list matches nothing. */
  ids?: readonly string[];
  /** Not these ids (the workspace's Knowledge Hubs, so a short list). */
  excludeIds?: readonly string[];
  /** Exact status. */
  status?: string;
  /** Tasks with this `fields.priority`, or null for tasks with no `priority` field. */
  priority?: string | null;
  /** Tasks whose assignee is this member (`assigneeUserId`) or Agent (`assigneeAgentConnectionId`). */
  assigneeId?: string;
  /** Tasks assigned to this member. */
  assigneeUserId?: string;
  /** Tasks assigned to this Agent connection. */
  assigneeAgentConnectionId?: string;
  /**
   * Tasks with no member assignee whose `fields.assignee` text, lowercased and
   * trimmed, equals this (already lowercased and trimmed).
   */
  unlinkedAssigneeName?: string;
  /** Tasks whose `fields.assignee` text, lowercased, equals this (already lowercased). */
  assigneeName?: string;
  /** Tasks whose `fields.area` text, lowercased, equals this (already lowercased). */
  area?: string;
  /** Records carrying this tag. */
  tag?: string;
  /** Records updated at or after this time (millisecond precision). */
  updatedSince?: Date;
  /** Records an active `contains` link from this project points to. */
  parentId?: string;
  /** Records in one of these sprints. An empty list matches nothing. */
  sprintIds?: readonly string[];
  /** Tasks in no sprint. */
  backlog?: boolean;
}

/**
 * Result order. Every order ends with most recently updated first, then id
 * descending, so it is total.
 * - `recent`: updated time only.
 * - `priority`: urgent, high, medium, low, then no priority.
 * - `order`: numeric `fields.order` ascending, records without one last.
 */
export type RecordSort = 'recent' | 'priority' | 'order';

/** Where a record sits in a `RecordSort`. */
export interface RecordSortKey {
  /** Numeric `fields.order`, or null. */
  order: number | null;
  /** `recordPriorityRank`. */
  priority: number;
  /** `updatedAt` in milliseconds. */
  updated: number;
  id: string;
}

export interface RecordFind {
  filter: RecordFilter;
  sort: RecordSort;
  /** Only records strictly after this key in `sort` order. */
  after?: RecordSortKey;
  /** At most this many records, first in `sort` order. */
  limit: number;
}

/** `fields.order` when it is a finite number, else null. */
export function recordSortOrder(record: MemoryRecord): number | null {
  const value = record.fields.order;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Priority rank for sorting: urgent 0 ... low 3; none (or not text) 4. */
export function recordPriorityRank(record: MemoryRecord): number {
  const value = typeof record.fields.priority === 'string' ? record.fields.priority : null;
  const index = MEMORY_PRIORITY_SORT_ORDER.indexOf(value as never);
  return index === -1 ? MEMORY_PRIORITY_SORT_ORDER.length - 1 : index;
}

export function recordSortKey(record: MemoryRecord): RecordSortKey {
  return {
    order: recordSortOrder(record),
    priority: recordPriorityRank(record),
    updated: record.updatedAt.getTime(),
    id: record.id,
  };
}

/** Negative when `left` comes first in `sort` order. */
export function compareRecordSortKeys(
  sort: RecordSort,
  left: RecordSortKey,
  right: RecordSortKey,
): number {
  if (sort === 'priority' && left.priority !== right.priority) {
    return left.priority - right.priority;
  }
  if (sort === 'order' && left.order !== right.order) {
    if (left.order === null) return 1;
    if (right.order === null) return -1;
    return left.order - right.order;
  }
  if (left.updated !== right.updated) return right.updated - left.updated;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

function lowerText(value: unknown): string | null {
  return typeof value === 'string' ? value.toLowerCase() : null;
}

/**
 * The filter as a predicate. `children` is the set of ids an active `contains`
 * link from `filter.parentId` points to; it is needed only with `parentId`.
 */
export function recordFilterPredicate(
  filter: RecordFilter,
  children: ReadonlySet<string> | null = null,
): (record: MemoryRecord) => boolean {
  const ids = filter.ids ? new Set(filter.ids) : null;
  const excludeIds = filter.excludeIds?.length ? new Set(filter.excludeIds) : null;
  const sprintIds = filter.sprintIds ? new Set(filter.sprintIds) : null;
  const since = filter.updatedSince ? filter.updatedSince.getTime() : null;
  if (filter.parentId !== undefined && !children) {
    throw new Error('recordFilterPredicate: parentId needs the project’s children.');
  }
  return (record) => {
    const task = record.type === 'task';
    if (filter.type !== undefined && record.type !== filter.type) return false;
    if (!filter.includeArchived && record.archivedAt !== null) return false;
    if (ids && !ids.has(record.id)) return false;
    if (excludeIds?.has(record.id)) return false;
    if (filter.status !== undefined && record.status !== filter.status) return false;
    if (filter.priority !== undefined) {
      if (!task) return false;
      if (
        filter.priority === null
          ? record.fields.priority !== undefined
          : record.fields.priority !== filter.priority
      ) {
        return false;
      }
    }
    if (
      filter.assigneeId !== undefined &&
      !(
        task &&
        (record.assigneeUserId === filter.assigneeId ||
          record.assigneeAgentConnectionId === filter.assigneeId)
      )
    ) {
      return false;
    }
    if (
      filter.assigneeUserId !== undefined &&
      !(task && record.assigneeUserId === filter.assigneeUserId)
    ) {
      return false;
    }
    if (
      filter.assigneeAgentConnectionId !== undefined &&
      !(task && record.assigneeAgentConnectionId === filter.assigneeAgentConnectionId)
    ) {
      return false;
    }
    if (
      filter.unlinkedAssigneeName !== undefined &&
      !(
        task &&
        !record.assigneeUserId &&
        lowerText(record.fields.assignee)?.trim() === filter.unlinkedAssigneeName
      )
    ) {
      return false;
    }
    if (
      filter.assigneeName !== undefined &&
      !(task && lowerText(record.fields.assignee) === filter.assigneeName)
    ) {
      return false;
    }
    if (filter.area !== undefined && !(task && lowerText(record.fields.area) === filter.area)) {
      return false;
    }
    if (filter.tag !== undefined && !record.tags.includes(filter.tag)) return false;
    if (since !== null && record.updatedAt.getTime() < since) return false;
    if (filter.parentId !== undefined && !children!.has(record.id)) return false;
    if (sprintIds && !(record.sprintId && sprintIds.has(record.sprintId))) return false;
    if (filter.backlog && !(task && !record.sprintId)) return false;
    return true;
  };
}
