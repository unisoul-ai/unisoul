/**
 * The memory rules, shared by every local store: validation, optimistic
 * concurrency, revisions, the link rules, sprints, search and history. It runs
 * on a synchronous MemoryBackend, so a write either fully commits or leaves
 * nothing behind.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { MemoryBackend } from './backend.js';
import {
  assertSprintDates,
  isFinishedTaskStatus,
  normalizeSprintDate,
  normalizeSprintGoal,
  normalizeSprintName,
  normalizeSprintPosition,
  normalizeSprintSlug,
  sprintArchivedReason,
  sprintCompletedReason,
  sprintCounts,
  sprintSlugFromName,
} from './sprints.js';
import {
  MEMORY_ARCHIVED_STATUS,
  MEMORY_DEFAULT_STATUS,
  MEMORY_LIMITS,
  MEMORY_RECORD_TYPES,
  MEMORY_SPRINT_LIMITS,
  MEMORY_TASK_PRIORITIES,
  MEMORY_TYPES_WITH_ARCHIVED_STATUS,
  MemoryError,
  type CommitChangeInput,
  type CommitResult,
  type MemoryArchiveChange,
  type MemoryHistoryOptions,
  type MemoryLink,
  type MemoryLinkChange,
  type MemoryLinkLabel,
  type MemoryLinkType,
  type MemoryLinkView,
  type MemoryParentProject,
  type MemoryRecord,
  type MemoryRecordContent,
  type MemoryRecordType,
  type MemoryRecordWithLinks,
  type MemoryRevision,
  type MemoryRevisionKind,
  type MemorySearchHit,
  type MemorySearchOptions,
  type MemorySearchResult,
  type MemorySnapshot,
  type MemorySprint,
  type MemorySprintArchiveResult,
  type MemorySprintAssignResult,
  type MemorySprintCompleteInput,
  type MemorySprintCompleteResult,
  type MemorySprintCompletionPreview,
  type MemorySprintCompletionStats,
  type MemorySprintCreateInput,
  type MemorySprintDetail,
  type MemorySprintPatch,
  type MemorySprintRef,
  type MemorySprintWithCounts,
  type MemorySummary,
  type MemorySummaryOptions,
  type MemoryUnarchiveChange,
  type MemoryUnlinkChange,
  type MemoryUpdateChange,
  type MemoryUpdatePatch,
} from './types.js';
import {
  applyUpdatePatch,
  assertNoSecrets,
  assertUpdatePatchShape,
  isMemoryLinkType,
  isMemoryRecordType,
  normalizeExpectedRevision,
  normalizeMemoryId,
  normalizeReason,
  normalizeStatus,
  normalizeTags,
  normalizeTaskTextFilter,
  normalizeUpdatedSince,
  validateCreate,
  type NormalizedActor,
} from './validate.js';

/** The reason stored on the contains link written by create with parentProjectId. */
export const CREATED_IN_PROJECT_REASON = 'Created inside this project.';

type Actor = NormalizedActor;
interface LinkEnds {
  fromId: string;
  toId: string;
  linkType: MemoryLinkType;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

/** sha256 of the canonical JSON form of a revision snapshot. */
export function memorySnapshotSha256(snapshot: MemorySnapshot): string {
  return createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
}

function contentOf(record: MemoryRecord): MemoryRecordContent {
  return {
    type: record.type,
    title: record.title,
    body: record.body,
    tags: record.tags,
    status: record.status,
    fields: record.fields,
  };
}

function snapshotOf(record: MemoryRecord): MemorySnapshot {
  return {
    type: record.type,
    title: record.title,
    body: record.body,
    tags: record.tags,
    status: record.status,
    fields: record.fields,
    archived_at: record.archivedAt ? record.archivedAt.toISOString() : null,
    // Task snapshots carry the sprint so history shows sprint moves.
    ...(record.type === 'task' ? { sprint_id: record.sprintId ?? null } : {}),
  };
}

function clampLimit(value: unknown, fallback: number, max: number, field: string): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new MemoryError('validation_failed', `${field} must be a whole number of 1 or more.`, {
      field,
    });
  }
  return Math.min(value, max);
}

const OUT_LABELS: Record<MemoryLinkType, MemoryLinkLabel> = {
  contains: 'contains',
  depends_on: 'depends on',
  related_to: 'related',
};
const IN_LABELS: Record<MemoryLinkType, MemoryLinkLabel> = {
  contains: 'part of',
  depends_on: 'blocks',
  related_to: 'related',
};

type CursorMode = 'rank' | 'order' | 'recent';
interface SearchCursor {
  m: CursorMode;
  r?: number;
  o?: number | null;
  u: string;
  i: string;
}

function encodeCursor(cursor: SearchCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(value: string, mode: CursorMode): SearchCursor {
  const invalid = () =>
    new MemoryError('validation_failed', 'cursor is not valid for this search.', {
      field: 'cursor',
    });
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw invalid();
  }
  const cursor = parsed as Partial<SearchCursor>;
  if (
    cursor.m !== mode ||
    typeof cursor.u !== 'string' ||
    Number.isNaN(Date.parse(cursor.u)) ||
    typeof cursor.i !== 'string'
  ) {
    throw invalid();
  }
  try {
    normalizeMemoryId(cursor.i, 'cursor');
  } catch {
    throw invalid();
  }
  if (mode === 'rank' && (typeof cursor.r !== 'number' || !Number.isFinite(cursor.r))) {
    throw invalid();
  }
  if (
    mode === 'order' &&
    cursor.o !== null &&
    (typeof cursor.o !== 'number' || !Number.isFinite(cursor.o))
  ) {
    throw invalid();
  }
  return cursor as SearchCursor;
}

interface SortKey {
  rank: number | null;
  order: number | null;
  updated: number;
  id: string;
}

/** Negative when `left` comes first in the result order for `mode`. */
function compareKeys(mode: CursorMode, left: SortKey, right: SortKey): number {
  if (mode === 'rank' && left.rank !== right.rank) {
    return (right.rank ?? 0) - (left.rank ?? 0);
  }
  if (mode === 'order' && left.order !== right.order) {
    if (left.order === null) return 1;
    if (right.order === null) return -1;
    return left.order - right.order;
  }
  if (left.updated !== right.updated) {
    return right.updated - left.updated;
  }
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

function sortOrderOf(record: MemoryRecord): number | null {
  const value = record.fields.order;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function lowerText(value: unknown): string | null {
  return typeof value === 'string' ? value.toLowerCase() : null;
}

export interface MemoryEngineOptions {
  /** Clock override for tests. The default clock never repeats or goes backwards. */
  now?: () => Date;
  /** Id generator override for tests. Must return lower-case uuids. */
  newId?: () => string;
}

export class MemoryEngine {
  private lastTick = 0;
  private readonly clock: (() => Date) | undefined;
  private readonly newId: () => string;

  constructor(
    readonly backend: MemoryBackend,
    options: MemoryEngineOptions = {},
  ) {
    this.clock = options.now;
    this.newId = options.newId ?? (() => randomUUID());
  }

  /** One timestamp per write, strictly after the previous one, like a database `now()`. */
  private tick(): Date {
    if (this.clock) {
      return this.clock();
    }
    const now = Math.max(Date.now(), this.lastTick + 1);
    this.lastTick = now;
    return new Date(now);
  }

  private write<T>(fn: (now: Date) => T): T {
    return this.backend.transaction(() => fn(this.tick()));
  }

  // ------------------------------------------------------------- record writes

  commitChange(workspaceId: string, actor: Actor, input: CommitChangeInput): CommitResult {
    const change = input?.change;
    if (!change || typeof change !== 'object') {
      throw new MemoryError('validation_failed', 'change is required.', { field: 'change' });
    }
    switch (change.kind) {
      case 'create': {
        const content = validateCreate(change);
        const sprintId =
          change.sprintId === undefined || change.sprintId === null
            ? null
            : normalizeMemoryId(change.sprintId, 'sprint_id');
        if (sprintId && content.type !== 'task') {
          throw new MemoryError(
            'sprint_rule_violation',
            `Only tasks can be in a sprint; this is a ${content.type}.`,
            { field: 'sprint_id' },
          );
        }
        if (change.parentProjectId === undefined || change.parentProjectId === null) {
          if (sprintId) {
            throw new MemoryError(
              'sprint_rule_violation',
              'A task with no project cannot be in a sprint. Pass parent_project_id with sprint_id.',
              { field: 'sprint_id' },
            );
          }
          return this.write((now) => this.create(workspaceId, actor, content, null, now));
        }
        const parentId = normalizeMemoryId(change.parentProjectId, 'parent_project_id');
        if (content.type === 'project') {
          throw new MemoryError(
            'link_rule_violation',
            'A project cannot be inside another project. A project contains tasks, notes and decisions.',
            { field: 'parent_project_id' },
          );
        }
        return this.write((now) =>
          this.createInProject(workspaceId, actor, content, parentId, sprintId, now),
        );
      }
      case 'update': {
        const id = normalizeMemoryId(change.id, 'id');
        const expected = normalizeExpectedRevision(change.expectedRevision, true)!;
        const reason = normalizeReason(change.reason, true)!;
        const moveSprint = change.sprintId !== undefined;
        const targetSprintId =
          change.sprintId === undefined || change.sprintId === null
            ? null
            : normalizeMemoryId(change.sprintId, 'sprint_id');
        const patchEmpty =
          change.patch === undefined ||
          (typeof change.patch === 'object' &&
            change.patch !== null &&
            !Array.isArray(change.patch) &&
            Object.values(change.patch).every((value) => value === undefined));
        if (!(moveSprint && patchEmpty)) {
          assertUpdatePatchShape(change.patch);
        }
        return this.write((now) =>
          moveSprint
            ? this.updateWithSprint(
                workspaceId,
                actor,
                id,
                expected,
                reason,
                patchEmpty ? null : change.patch!,
                targetSprintId,
                now,
              )
            : this.update(workspaceId, actor, id, expected, reason, change, now),
        );
      }
      case 'archive':
      case 'unarchive': {
        const id = normalizeMemoryId(change.id, 'id');
        const expected = normalizeExpectedRevision(change.expectedRevision, false);
        const reason = normalizeReason(change.reason, true)!;
        return this.write((now) =>
          this.setArchived(workspaceId, actor, id, expected, reason, change, now),
        );
      }
      case 'link': {
        const ends = this.parseLinkEnds(change);
        const reason = normalizeReason(change.reason, false);
        if (change.replaceParent !== undefined && typeof change.replaceParent !== 'boolean') {
          throw new MemoryError('validation_failed', 'replaceParent must be true or false.', {
            field: 'replaceParent',
          });
        }
        return this.write((now) =>
          this.link(workspaceId, actor, ends, reason, change.replaceParent === true, now),
        );
      }
      case 'unlink': {
        const ends = this.parseLinkEnds(change);
        const reason = normalizeReason(change.reason, true)!;
        return this.write((now) => this.unlink(workspaceId, actor, ends, reason, now));
      }
      default:
        throw new MemoryError(
          'validation_failed',
          'change.kind must be one of: create, update, archive, unarchive, link, unlink.',
          { field: 'change.kind' },
        );
    }
  }

  private loadRecord(workspaceId: string, id: string): MemoryRecord {
    const found = this.backend.getRecord(workspaceId, id);
    if (!found) {
      throw new MemoryError('not_found', 'No memory record with that id in this workspace.', {
        id,
      });
    }
    return found;
  }

  private assertRevision(record: MemoryRecord, expected: number | null): void {
    if (expected !== null && expected !== record.revision) {
      throw new MemoryError(
        'revision_conflict',
        `The record changed since you read it: you sent revision ${expected}, the current revision is ${record.revision}. Re-read it and apply your change again.`,
        { currentRevision: record.revision, currentRecord: record },
      );
    }
  }

  private assertNotArchived(record: MemoryRecord): void {
    if (record.archivedAt) {
      throw new MemoryError(
        'record_archived',
        `The ${record.type} "${record.title}" is archived. Unarchive it first.`,
        { id: record.id },
      );
    }
  }

  private writeRevision(
    workspaceId: string,
    actor: Actor,
    record: MemoryRecord,
    kind: MemoryRevisionKind,
    reason: string | null,
    now: Date,
  ): void {
    const snapshot = snapshotOf(record);
    this.backend.insertRevision(workspaceId, {
      id: this.newId(),
      recordId: record.id,
      revision: record.revision,
      changeKind: kind,
      reason,
      snapshot,
      contentSha256: memorySnapshotSha256(snapshot),
      agentConnectionId: actor.agentConnectionId,
      actorName: actor.name,
      actorUserId: actor.userId,
      client: actor.client,
      createdAt: now,
    });
  }

  private create(
    workspaceId: string,
    actor: Actor,
    content: MemoryRecordContent,
    sprintId: string | null,
    now: Date,
  ): CommitResult {
    const record: MemoryRecord = {
      id: this.newId(),
      workspaceId,
      ...content,
      revision: 1,
      createdAt: now,
      createdByAgentConnectionId: actor.agentConnectionId,
      createdByName: actor.name,
      createdByUserId: actor.userId,
      updatedAt: now,
      updatedByAgentConnectionId: actor.agentConnectionId,
      updatedByName: actor.name,
      updatedByUserId: actor.userId,
      archivedAt: null,
      sprintId,
    };
    this.backend.insertRecord(record);
    this.writeRevision(workspaceId, actor, record, 'create', null, now);
    return { record, revision: record.revision };
  }

  /**
   * Create a task, note or decision inside a project: the parent is checked
   * with the link rules, then the record, its revision 1 and the active
   * contains link are written together. The parent's revision is not bumped.
   */
  private createInProject(
    workspaceId: string,
    actor: Actor,
    content: MemoryRecordContent,
    parentId: string,
    sprintId: string | null,
    now: Date,
  ): CommitResult {
    if (sprintId) {
      this.assertSprintTakesTasks(this.loadSprint(workspaceId, sprintId), parentId);
    }
    const parent = this.loadRecord(workspaceId, parentId);
    this.assertNotArchived(parent);
    this.assertCanContain(parent, content.type);
    const created = this.create(workspaceId, actor, content, sprintId, now);
    const link = this.insertLink(
      workspaceId,
      actor,
      { fromId: parent.id, toId: created.record.id, linkType: 'contains' },
      CREATED_IN_PROJECT_REASON,
      now,
    );
    return { ...created, link };
  }

  private saveRecord(
    actor: Actor,
    current: MemoryRecord,
    next: MemoryRecordContent,
    archived: 'keep' | 'set' | 'clear',
    now: Date,
    sprint: { id: string | null } | null = null,
  ): MemoryRecord {
    const record: MemoryRecord = {
      ...current,
      title: next.title,
      body: next.body,
      tags: next.tags,
      status: next.status,
      fields: next.fields,
      revision: current.revision + 1,
      updatedAt: now,
      updatedByAgentConnectionId: actor.agentConnectionId,
      updatedByName: actor.name,
      updatedByUserId: actor.userId,
      archivedAt: archived === 'set' ? now : archived === 'clear' ? null : current.archivedAt,
      sprintId: sprint ? sprint.id : (current.sprintId ?? null),
    };
    this.backend.updateRecord(record);
    return record;
  }

  private update(
    workspaceId: string,
    actor: Actor,
    id: string,
    expected: number,
    reason: string,
    change: MemoryUpdateChange,
    now: Date,
  ): CommitResult {
    const current = this.loadRecord(workspaceId, id);
    this.assertRevision(current, expected);
    this.assertNotArchived(current);
    const next = applyUpdatePatch(contentOf(current), change.patch!);
    const record = this.saveRecord(actor, current, next, 'keep', now);
    this.writeRevision(workspaceId, actor, record, 'update', reason, now);
    return { record, revision: record.revision };
  }

  private setArchived(
    workspaceId: string,
    actor: Actor,
    id: string,
    expected: number | null,
    reason: string,
    change: MemoryArchiveChange | MemoryUnarchiveChange,
    now: Date,
  ): CommitResult {
    const current = this.loadRecord(workspaceId, id);
    this.assertRevision(current, expected);
    const hasArchivedStatus = MEMORY_TYPES_WITH_ARCHIVED_STATUS.includes(current.type);
    const next = contentOf(current);
    if (change.kind === 'archive') {
      this.assertNotArchived(current);
      if (hasArchivedStatus) {
        next.status = MEMORY_ARCHIVED_STATUS;
      }
    } else {
      if (!current.archivedAt) {
        throw new MemoryError(
          'validation_failed',
          `The ${current.type} "${current.title}" is not archived.`,
          { field: 'id' },
        );
      }
      if (hasArchivedStatus) {
        const earlier = this.backend
          .listRevisions(workspaceId, current.id)
          .find((revision) => revision.snapshot.status !== MEMORY_ARCHIVED_STATUS);
        next.status = earlier?.snapshot.status ?? MEMORY_DEFAULT_STATUS[current.type];
      }
    }
    const record = this.saveRecord(
      actor,
      current,
      next,
      change.kind === 'archive' ? 'set' : 'clear',
      now,
    );
    this.writeRevision(workspaceId, actor, record, change.kind, reason, now);
    return { record, revision: record.revision };
  }

  private parseLinkEnds(change: MemoryLinkChange | MemoryUnlinkChange): LinkEnds {
    if (!isMemoryLinkType(change.linkType)) {
      throw new MemoryError(
        'validation_failed',
        'linkType must be one of: contains, depends_on, related_to.',
        { field: 'linkType' },
      );
    }
    let fromId = normalizeMemoryId(change.fromId, 'fromId');
    let toId = normalizeMemoryId(change.toId, 'toId');
    if (fromId === toId) {
      throw new MemoryError('link_rule_violation', 'A record cannot be linked to itself.', {});
    }
    if (change.linkType === 'related_to' && toId < fromId) {
      // Symmetric: stored once with the lower uuid first.
      [fromId, toId] = [toId, fromId];
    }
    return { fromId, toId, linkType: change.linkType };
  }

  private loadEnds(
    workspaceId: string,
    fromId: string,
    toId: string,
  ): { from: MemoryRecord; to: MemoryRecord } {
    const from = this.backend.getRecord(workspaceId, fromId);
    const to = this.backend.getRecord(workspaceId, toId);
    if (!from || !to) {
      throw new MemoryError('not_found', 'Both linked records must exist in this workspace.', {
        missing: [!from ? 'fromId' : null, !to ? 'toId' : null].filter(Boolean),
      });
    }
    this.assertNotArchived(from);
    this.assertNotArchived(to);
    return { from, to };
  }

  private removeLink(actor: Actor, link: MemoryLink, reason: string, now: Date): MemoryLink {
    const removed: MemoryLink = {
      ...link,
      removedAt: now,
      removedByAgentConnectionId: actor.agentConnectionId,
      removedByName: actor.name,
      removedByUserId: actor.userId,
      removedReason: reason,
    };
    this.backend.updateLink(removed);
    return removed;
  }

  /** The contains rules: only a project contains, and never another project. */
  private assertCanContain(parent: MemoryRecord, childType: MemoryRecordType): void {
    if (parent.type !== 'project') {
      throw new MemoryError(
        'link_rule_violation',
        `Only a project can contain records; "${parent.title}" is a ${parent.type}.`,
        {},
      );
    }
    if (childType === 'project') {
      throw new MemoryError(
        'link_rule_violation',
        'A project cannot be inside another project. A project contains tasks, notes and decisions.',
        {},
      );
    }
  }

  /** The one link insert, so link and create-in-project share fields and provenance. */
  private insertLink(
    workspaceId: string,
    actor: Actor,
    ends: LinkEnds,
    reason: string | null,
    now: Date,
  ): MemoryLink {
    const link: MemoryLink = {
      id: this.newId(),
      workspaceId,
      fromId: ends.fromId,
      toId: ends.toId,
      linkType: ends.linkType,
      reason,
      createdAt: now,
      createdByAgentConnectionId: actor.agentConnectionId,
      createdByName: actor.name,
      createdByUserId: actor.userId,
      removedAt: null,
      removedByAgentConnectionId: null,
      removedByName: null,
      removedByUserId: null,
      removedReason: null,
    };
    this.backend.insertLink(link);
    return link;
  }

  /** True when `startId` reaches `targetId` through active depends_on links. */
  private dependsOnReaches(workspaceId: string, startId: string, targetId: string): boolean {
    const edges = new Map<string, string[]>();
    for (const link of this.backend.listLinks(workspaceId, { linkType: 'depends_on' })) {
      const list = edges.get(link.fromId) ?? [];
      list.push(link.toId);
      edges.set(link.fromId, list);
    }
    const seen = new Set<string>([startId]);
    const queue = [startId];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (id === targetId) return true;
      for (const next of edges.get(id) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  }

  private link(
    workspaceId: string,
    actor: Actor,
    ends: LinkEnds,
    reason: string | null,
    replaceParent: boolean,
    now: Date,
  ): CommitResult {
    const { fromId, toId, linkType } = ends;
    const { from, to } = this.loadEnds(workspaceId, fromId, toId);
    const duplicate = this.backend.listLinks(workspaceId, { fromId, toId, linkType });
    if (duplicate.length > 0) {
      throw new MemoryError('link_rule_violation', 'That link already exists.', {
        linkId: duplicate[0]!.id,
      });
    }

    let replacedLink: MemoryLink | undefined;
    if (linkType === 'contains') {
      this.assertCanContain(from, to.type);
      const parent = this.backend.listLinks(workspaceId, { toId, linkType: 'contains' })[0];
      if (parent && to.sprintId) {
        throw new MemoryError(
          'sprint_rule_violation',
          `"${to.title}" is in a sprint of its current project. Move it to the backlog (sprint_assign with backlog: true) before moving it to another project.`,
          { field: 'to_id' },
        );
      }
      if (parent) {
        if (!replaceParent) {
          throw new MemoryError(
            'parent_conflict',
            `"${to.title}" already belongs to another project. Pass replaceParent: true to move it.`,
            { currentParentId: parent.fromId },
          );
        }
        replacedLink = this.removeLink(actor, parent, reason ?? 'Moved to another project.', now);
      }
    } else if (linkType === 'depends_on') {
      if (from.type !== 'task' || to.type !== 'task') {
        throw new MemoryError('link_rule_violation', 'depends_on links only join two tasks.', {});
      }
      if (this.dependsOnReaches(workspaceId, toId, fromId)) {
        throw new MemoryError(
          'cycle_detected',
          `"${to.title}" already depends on "${from.title}" (directly or through other tasks), so this link would create a cycle.`,
          {},
        );
      }
    }

    const link = this.insertLink(workspaceId, actor, ends, reason, now);
    return {
      record: from,
      revision: from.revision,
      link,
      ...(replacedLink ? { replacedLink } : {}),
    };
  }

  private unlink(
    workspaceId: string,
    actor: Actor,
    ends: LinkEnds,
    reason: string,
    now: Date,
  ): CommitResult {
    const { fromId, toId, linkType } = ends;
    const { from, to } = this.loadEnds(workspaceId, fromId, toId);
    if (linkType === 'contains' && to.sprintId) {
      throw new MemoryError(
        'sprint_rule_violation',
        `"${to.title}" is in a sprint of this project. Move it to the backlog (sprint_assign with backlog: true) before removing it from the project.`,
        { field: 'to_id' },
      );
    }
    const existing = this.backend.listLinks(workspaceId, { fromId, toId, linkType })[0];
    if (!existing) {
      throw new MemoryError('not_found', 'There is no active link like that to remove.', {});
    }
    const link = this.removeLink(actor, existing, reason, now);
    return { record: from, revision: from.revision, link };
  }

  // --------------------------------------------------------------------- reads

  /** The record plus its active links, labelled for the reader. Archived records are returned. */
  getRecord(workspaceId: string, rawId: string): MemoryRecordWithLinks {
    const id = normalizeMemoryId(rawId, 'id');
    const record = this.loadRecord(workspaceId, id);
    const linksOut: MemoryLinkView[] = [];
    const linksIn: MemoryLinkView[] = [];
    for (const link of this.backend.listLinks(workspaceId, { eitherId: id })) {
      const otherId = link.fromId === id ? link.toId : link.fromId;
      const other = this.backend.getRecord(workspaceId, otherId);
      if (!other) continue;
      const view = (label: MemoryLinkLabel): MemoryLinkView => ({
        linkId: link.id,
        linkType: link.linkType,
        label,
        reason: link.reason,
        createdAt: link.createdAt,
        createdByName: link.createdByName,
        createdByUserId: link.createdByUserId ?? null,
        other: {
          id: other.id,
          type: other.type,
          title: other.title,
          status: other.status,
          archived: other.archivedAt !== null,
        },
      });
      if (link.linkType === 'related_to') {
        // Symmetric: shown from both ends and in both directions.
        linksOut.push(view('related'));
        linksIn.push(view('related'));
      } else if (link.fromId === id) {
        linksOut.push(view(OUT_LABELS[link.linkType]));
      } else {
        linksIn.push(view(IN_LABELS[link.linkType]));
      }
    }
    return { record, linksOut, linksIn };
  }

  search(workspaceId: string, options: MemorySearchOptions = {}): MemorySearchResult {
    const limit = clampLimit(
      options.limit,
      MEMORY_LIMITS.searchLimitDefault,
      MEMORY_LIMITS.searchLimitMax,
      'limit',
    );
    const query = typeof options.query === 'string' ? options.query.trim() : '';
    if (query.length > MEMORY_LIMITS.queryMax) {
      throw new MemoryError(
        'validation_failed',
        `query must be at most ${MEMORY_LIMITS.queryMax} characters.`,
        { field: 'query' },
      );
    }

    const filters: Array<(record: MemoryRecord) => boolean> = [];
    if (options.type !== undefined && !isMemoryRecordType(options.type)) {
      throw new MemoryError(
        'validation_failed',
        'type must be one of: project, task, note, decision.',
        { field: 'type' },
      );
    }
    if (options.status !== undefined) {
      if (typeof options.status !== 'string' || options.status.length === 0) {
        throw new MemoryError('validation_failed', 'status must be text.', { field: 'status' });
      }
      if (options.type && options.status !== MEMORY_ARCHIVED_STATUS) {
        normalizeStatus(options.type, options.status);
      }
      const status = options.status;
      filters.push((record) => record.status === status);
    }
    if (options.priority !== undefined) {
      if (!(MEMORY_TASK_PRIORITIES as readonly string[]).includes(options.priority)) {
        throw new MemoryError(
          'validation_failed',
          `priority must be one of: ${MEMORY_TASK_PRIORITIES.join(', ')}.`,
          { field: 'priority' },
        );
      }
      const priority = options.priority;
      filters.push((record) => record.type === 'task' && record.fields.priority === priority);
    }
    if (options.tag !== undefined) {
      const [tag] = normalizeTags([options.tag]);
      filters.push((record) => record.tags.includes(tag!));
    }
    if (options.assignee !== undefined) {
      const assignee = normalizeTaskTextFilter(
        options.assignee,
        'assignee',
        MEMORY_LIMITS.assigneeMax,
      ).toLowerCase();
      filters.push(
        (record) => record.type === 'task' && lowerText(record.fields.assignee) === assignee,
      );
    }
    if (options.area !== undefined) {
      const area = normalizeTaskTextFilter(
        options.area,
        'area',
        MEMORY_LIMITS.areaMax,
      ).toLowerCase();
      filters.push((record) => record.type === 'task' && lowerText(record.fields.area) === area);
    }
    if (options.updatedSince !== undefined) {
      const since = Date.parse(normalizeUpdatedSince(options.updatedSince, 'updated_since'));
      filters.push((record) => record.updatedAt.getTime() >= since);
    }
    let projectId: string | null = null;
    if (options.projectId !== undefined) {
      projectId = normalizeMemoryId(options.projectId, 'projectId');
      const children = new Set(
        this.backend
          .listLinks(workspaceId, { fromId: projectId, linkType: 'contains' })
          .map((link) => link.toId),
      );
      filters.push((record) => children.has(record.id));
    }
    const sprintFilter = this.sprintFilter(
      workspaceId,
      projectId,
      options.sprintId,
      options.sprint,
    );
    if (sprintFilter) {
      filters.push(sprintFilter);
    }

    const mode: CursorMode = query ? 'rank' : projectId ? 'order' : 'recent';
    const cursor = options.cursor ? decodeCursor(options.cursor, mode) : null;
    const ranks = mode === 'rank' ? this.backend.textSearch(workspaceId, query) : null;
    if (ranks) {
      filters.push((record) => ranks.has(record.id));
    }

    const keyOf = (record: MemoryRecord): SortKey => ({
      rank: ranks ? (ranks.get(record.id) ?? null) : null,
      order: sortOrderOf(record),
      updated: record.updatedAt.getTime(),
      id: record.id,
    });
    let candidates = this.backend
      .listRecords(workspaceId, {
        ...(options.type !== undefined ? { type: options.type } : {}),
        includeArchived: options.includeArchived === true,
      })
      .filter((record) => filters.every((filter) => filter(record)))
      .map((record) => ({ record, key: keyOf(record) }))
      .sort((left, right) => compareKeys(mode, left.key, right.key));
    if (cursor) {
      const after: SortKey = {
        rank: cursor.r ?? null,
        order: cursor.o ?? null,
        updated: Date.parse(cursor.u),
        id: cursor.i,
      };
      candidates = candidates.filter((item) => compareKeys(mode, item.key, after) > 0);
    }
    const page = candidates.slice(0, limit);
    const last = page[page.length - 1];
    const nextCursor =
      candidates.length > limit && last
        ? encodeCursor({
            m: mode,
            ...(mode === 'rank' ? { r: last.key.rank ?? 0 } : {}),
            ...(mode === 'order' ? { o: last.key.order } : {}),
            u: last.record.updatedAt.toISOString(),
            i: last.record.id,
          })
        : null;
    const sprintRefs = new Map<string, MemorySprintRef | null>();
    const sprintRef = (id: string | null | undefined): MemorySprintRef | null => {
      if (!id) return null;
      if (!sprintRefs.has(id)) {
        const sprint = this.backend.getSprint(workspaceId, id);
        sprintRefs.set(id, sprint ? { id, name: sprint.name, status: sprint.status } : null);
      }
      return sprintRefs.get(id) ?? null;
    };
    return {
      items: page.map(({ record, key }): MemorySearchHit => ({
        record,
        rank: mode === 'rank' ? key.rank : null,
        sprint: sprintRef(record.sprintId),
      })),
      nextCursor,
    };
  }

  getHistory(
    workspaceId: string,
    rawId: string,
    options: MemoryHistoryOptions = {},
  ): MemoryRevision[] {
    const id = normalizeMemoryId(rawId, 'id');
    const limit = clampLimit(
      options.limit,
      MEMORY_LIMITS.historyLimitDefault,
      MEMORY_LIMITS.historyLimitMax,
      'limit',
    );
    const before =
      options.beforeRevision === undefined
        ? null
        : normalizeExpectedRevision(options.beforeRevision, true);
    this.loadRecord(workspaceId, id);
    return this.backend
      .listRevisions(workspaceId, id)
      .filter((revision) => before === null || revision.revision < before)
      .slice(0, limit);
  }

  /** The active `contains` parent of each id. Ids without a parent are absent. */
  getParentProjects(workspaceId: string, ids: readonly string[]): Map<string, MemoryParentProject> {
    const childIds = [...new Set(ids.map((id) => normalizeMemoryId(id, 'id')))];
    const parents = new Map<string, MemoryParentProject>();
    for (const childId of childIds) {
      const link = this.backend.listLinks(workspaceId, { toId: childId, linkType: 'contains' })[0];
      const parent = link ? this.backend.getRecord(workspaceId, link.fromId) : null;
      if (parent) {
        parents.set(childId, { id: parent.id, title: parent.title });
      }
    }
    return parents;
  }

  /** Counts by type and status, plus projects with their task counts. Read-only. */
  getSummary(workspaceId: string, options: MemorySummaryOptions = {}): MemorySummary {
    const includeArchived = options.includeArchived === true;
    const records = this.backend.listRecords(workspaceId, { includeArchived });
    const byType = Object.fromEntries(MEMORY_RECORD_TYPES.map((type) => [type, 0])) as Record<
      MemoryRecordType,
      number
    >;
    const byStatus = Object.fromEntries(MEMORY_RECORD_TYPES.map((type) => [type, {}])) as Record<
      MemoryRecordType,
      Record<string, number>
    >;
    for (const record of records) {
      byType[record.type] += 1;
      byStatus[record.type][record.status] = (byStatus[record.type][record.status] ?? 0) + 1;
    }
    const tasks = new Set(
      records.filter((record) => record.type === 'task').map((record) => record.id),
    );
    const projects = records
      .filter((record) => record.type === 'project')
      .map((project) => ({
        id: project.id,
        title: project.title,
        status: project.status,
        archived: project.archivedAt !== null,
        taskCount: this.backend
          .listLinks(workspaceId, { fromId: project.id, linkType: 'contains' })
          .filter((link) => tasks.has(link.toId)).length,
      }))
      .sort((left, right) => {
        const a = left.title.toLowerCase();
        const b = right.title.toLowerCase();
        if (a !== b) return a < b ? -1 : 1;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
    return { total: records.length, byType, byStatus, projects };
  }

  // ------------------------------------------------------------------- sprints

  private loadSprint(workspaceId: string, id: string): MemorySprint {
    const found = this.backend.getSprint(workspaceId, id);
    if (!found) {
      throw new MemoryError('not_found', 'No sprint with that id in this workspace.', { id });
    }
    return found;
  }

  private assertSprintOpen(sprint: MemorySprint): void {
    if (sprint.archivedAt) {
      throw new MemoryError('sprint_rule_violation', `The sprint "${sprint.name}" is archived.`, {
        sprintId: sprint.id,
      });
    }
    if (sprint.status === 'completed') {
      throw new MemoryError(
        'sprint_completed',
        `The sprint "${sprint.name}" is completed and read-only.`,
        { sprintId: sprint.id },
      );
    }
  }

  /** A task of `projectId` can join this sprint: same project, not archived, not completed. */
  private assertSprintTakesTasks(sprint: MemorySprint, projectId: string | null): void {
    this.assertSprintOpen(sprint);
    if (!projectId) {
      throw new MemoryError(
        'sprint_rule_violation',
        'A task with no project cannot be in a sprint. Put it in the sprint’s project first.',
        { field: 'sprint_id' },
      );
    }
    if (sprint.projectId !== projectId) {
      throw new MemoryError(
        'sprint_rule_violation',
        `The sprint "${sprint.name}" belongs to another project. A task can only be in a sprint of its own project.`,
        { field: 'sprint_id' },
      );
    }
  }

  private projectIdOf(workspaceId: string, id: string): string | null {
    return (
      this.backend.listLinks(workspaceId, { toId: id, linkType: 'contains' })[0]?.fromId ?? null
    );
  }

  /** Moves one task to a sprint (or the backlog) with a revision. */
  private moveTask(
    workspaceId: string,
    actor: Actor,
    task: MemoryRecord,
    sprintId: string | null,
    reason: string,
    now: Date,
  ): MemoryRecord {
    const record = this.saveRecord(actor, task, contentOf(task), 'keep', now, { id: sprintId });
    this.writeRevision(workspaceId, actor, record, 'update', reason, now);
    return record;
  }

  /** Task update that also moves the task to a sprint or the backlog (one revision). */
  private updateWithSprint(
    workspaceId: string,
    actor: Actor,
    id: string,
    expected: number,
    reason: string,
    patch: MemoryUpdatePatch | null,
    targetSprintId: string | null,
    now: Date,
  ): CommitResult {
    const current = this.loadRecord(workspaceId, id);
    this.assertRevision(current, expected);
    this.assertNotArchived(current);
    if (current.type !== 'task') {
      throw new MemoryError(
        'sprint_rule_violation',
        `Only tasks can be in a sprint; "${current.title}" is a ${current.type}.`,
        { field: 'sprint_id' },
      );
    }
    const from = current.sprintId ? this.backend.getSprint(workspaceId, current.sprintId) : null;
    if (from && from.id !== targetSprintId && from.status === 'completed') {
      throw new MemoryError(
        'sprint_completed',
        `"${current.title}" is in the completed sprint "${from.name}", which is read-only.`,
        { sprintId: from.id },
      );
    }
    if (targetSprintId && targetSprintId !== current.sprintId) {
      this.assertSprintTakesTasks(
        this.loadSprint(workspaceId, targetSprintId),
        this.projectIdOf(workspaceId, current.id),
      );
    }
    const next = patch ? applyUpdatePatch(contentOf(current), patch) : contentOf(current);
    const record = this.saveRecord(actor, current, next, 'keep', now, { id: targetSprintId });
    this.writeRevision(workspaceId, actor, record, 'update', reason, now);
    return { record, revision: record.revision };
  }

  private nextPosition(workspaceId: string, projectId: string): number {
    const all = this.backend.listSprints(workspaceId, { projectId, includeArchived: true });
    return all.reduce((max, sprint) => Math.max(max, sprint.position), -1) + 1;
  }

  private assertSlugFree(
    workspaceId: string,
    projectId: string,
    slug: string,
    exceptId: string | null,
  ): void {
    const clash = this.backend
      .listSprints(workspaceId, { projectId })
      .find((sprint) => sprint.slug === slug && sprint.id !== exceptId);
    if (clash) {
      throw new MemoryError(
        'validation_failed',
        `The sprint "${clash.name}" in this project already uses the slug "${slug}". Pick another name or pass a slug.`,
        { field: 'slug' },
      );
    }
  }

  private insertSprint(
    workspaceId: string,
    actor: Actor,
    values: {
      projectId: string;
      name: string;
      slug: string;
      goal: string | null;
      startsOn: string | null;
      endsOn: string | null;
      position: number;
    },
    now: Date,
  ): MemorySprint {
    this.assertSlugFree(workspaceId, values.projectId, values.slug, null);
    const sprint: MemorySprint = {
      id: this.newId(),
      workspaceId,
      ...values,
      status: 'planned',
      revision: 1,
      startedAt: null,
      completedAt: null,
      completionStats: null,
      archivedAt: null,
      createdAt: now,
      createdByAgentConnectionId: actor.agentConnectionId,
      createdByUserId: actor.userId,
      createdByName: actor.name,
      updatedAt: now,
      updatedByAgentConnectionId: actor.agentConnectionId,
      updatedByUserId: actor.userId,
      updatedByName: actor.name,
    };
    this.backend.insertSprint(sprint);
    return sprint;
  }

  /** The one sprint save: bumps revision and provenance. */
  private saveSprint(
    actor: Actor,
    sprint: MemorySprint,
    set: Partial<MemorySprint>,
    now: Date,
  ): MemorySprint {
    const next: MemorySprint = {
      ...sprint,
      ...set,
      revision: sprint.revision + 1,
      updatedAt: now,
      updatedByAgentConnectionId: actor.agentConnectionId,
      updatedByUserId: actor.userId,
      updatedByName: actor.name,
    };
    this.backend.updateSprint(next);
    return next;
  }

  createSprint(workspaceId: string, actor: Actor, input: MemorySprintCreateInput): MemorySprint {
    const projectId = normalizeMemoryId(input?.projectId, 'project_id');
    const name = normalizeSprintName(input.name);
    const slug =
      input.slug === undefined || input.slug === null
        ? sprintSlugFromName(name)
        : normalizeSprintSlug(input.slug);
    const goal = normalizeSprintGoal(input.goal);
    const startsOn = normalizeSprintDate(input.startsOn, 'starts_on');
    const endsOn = normalizeSprintDate(input.endsOn, 'ends_on');
    assertSprintDates(startsOn, endsOn);
    const position =
      input.position === undefined || input.position === null
        ? null
        : normalizeSprintPosition(input.position);
    normalizeReason(input.reason, false);
    assertNoSecrets({ title: name, body: goal ?? '', tags: [] });
    return this.write((now) => {
      const project = this.loadRecord(workspaceId, projectId);
      if (project.type !== 'project') {
        throw new MemoryError(
          'sprint_rule_violation',
          `Sprints belong to a project; "${project.title}" is a ${project.type}.`,
          { field: 'project_id' },
        );
      }
      this.assertNotArchived(project);
      return this.insertSprint(
        workspaceId,
        actor,
        {
          projectId,
          name,
          slug,
          goal,
          startsOn,
          endsOn,
          position: position ?? this.nextPosition(workspaceId, projectId),
        },
        now,
      );
    });
  }

  updateSprint(
    workspaceId: string,
    actor: Actor,
    sprintId: string,
    expectedRevision: number,
    reason: string,
    patch: MemorySprintPatch,
  ): MemorySprint {
    const id = normalizeMemoryId(sprintId, 'sprint_id');
    const expected = normalizeExpectedRevision(expectedRevision, true)!;
    normalizeReason(reason, true);
    if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) {
      throw new MemoryError('validation_failed', 'patch is empty.', { field: 'patch' });
    }
    const name = patch.name === undefined ? undefined : normalizeSprintName(patch.name);
    const slug = patch.slug === undefined ? undefined : normalizeSprintSlug(patch.slug);
    const goal = patch.goal === undefined ? undefined : normalizeSprintGoal(patch.goal);
    const startsOn =
      patch.startsOn === undefined ? undefined : normalizeSprintDate(patch.startsOn, 'starts_on');
    const endsOn =
      patch.endsOn === undefined ? undefined : normalizeSprintDate(patch.endsOn, 'ends_on');
    const position =
      patch.position === undefined ? undefined : normalizeSprintPosition(patch.position);
    assertNoSecrets({ title: name ?? '', body: goal ?? '', tags: [] });
    return this.write((now) => {
      const sprint = this.loadSprint(workspaceId, id);
      if (sprint.revision !== expected) {
        throw new MemoryError(
          'revision_conflict',
          `The sprint changed since you read it: you sent revision ${expected}, the current revision is ${sprint.revision}. Re-read it and apply your change again.`,
          { currentRevision: sprint.revision },
        );
      }
      this.assertSprintOpen(sprint);
      const nextStarts = startsOn === undefined ? sprint.startsOn : startsOn;
      const nextEnds = endsOn === undefined ? sprint.endsOn : endsOn;
      assertSprintDates(nextStarts, nextEnds);
      if (slug !== undefined && slug !== sprint.slug) {
        this.assertSlugFree(workspaceId, sprint.projectId, slug, sprint.id);
      }
      const set: Partial<MemorySprint> = {};
      if (name !== undefined) set.name = name;
      if (slug !== undefined) set.slug = slug;
      if (goal !== undefined) set.goal = goal;
      if (startsOn !== undefined) set.startsOn = startsOn;
      if (endsOn !== undefined) set.endsOn = endsOn;
      if (position !== undefined) set.position = position;
      return this.saveSprint(actor, sprint, set, now);
    });
  }

  private activeSprintOf(
    workspaceId: string,
    projectId: string,
    exceptId: string,
  ): MemorySprint | null {
    return (
      this.backend
        .listSprints(workspaceId, { projectId })
        .find((sprint) => sprint.status === 'active' && sprint.id !== exceptId) ?? null
    );
  }

  private startLoaded(
    workspaceId: string,
    actor: Actor,
    sprint: MemorySprint,
    now: Date,
  ): MemorySprint {
    this.assertSprintOpen(sprint);
    if (sprint.status !== 'planned') {
      throw new MemoryError(
        'sprint_rule_violation',
        `The sprint "${sprint.name}" is already ${sprint.status}.`,
        { sprintId: sprint.id },
      );
    }
    const active = this.activeSprintOf(workspaceId, sprint.projectId, sprint.id);
    if (active) {
      throw new MemoryError(
        'sprint_active_conflict',
        `The sprint "${active.name}" is already active in this project. Complete it before starting "${sprint.name}".`,
        { activeSprintId: active.id, activeSprintName: active.name },
      );
    }
    return this.saveSprint(actor, sprint, { status: 'active', startedAt: now }, now);
  }

  startSprint(workspaceId: string, actor: Actor, sprintId: string, reason: string): MemorySprint {
    const id = normalizeMemoryId(sprintId, 'sprint_id');
    normalizeReason(reason, true);
    return this.write((now) =>
      this.startLoaded(workspaceId, actor, this.loadSprint(workspaceId, id), now),
    );
  }

  assignSprint(
    workspaceId: string,
    actor: Actor,
    input: { taskIds: string[]; sprintId?: string | null; backlog?: boolean; reason: string },
  ): MemorySprintAssignResult {
    if (!Array.isArray(input?.taskIds) || input.taskIds.length === 0) {
      throw new MemoryError('validation_failed', 'task_ids must list 1 or more task ids.', {
        field: 'task_ids',
      });
    }
    if (input.taskIds.length > MEMORY_SPRINT_LIMITS.assignMax) {
      throw new MemoryError(
        'validation_failed',
        `task_ids can list at most ${MEMORY_SPRINT_LIMITS.assignMax} tasks per call.`,
        { field: 'task_ids' },
      );
    }
    const taskIds = [...new Set(input.taskIds.map((id) => normalizeMemoryId(id, 'task_ids')))];
    const hasSprint = input.sprintId !== undefined && input.sprintId !== null;
    if (hasSprint === (input.backlog === true)) {
      throw new MemoryError(
        'validation_failed',
        'Pass either sprint_id (move into that sprint) or backlog: true (move to the backlog).',
        { field: 'sprint_id' },
      );
    }
    const targetId = hasSprint ? normalizeMemoryId(input.sprintId, 'sprint_id') : null;
    const reason = normalizeReason(input.reason, true)!;
    return this.write((now) => {
      const target = targetId ? this.loadSprint(workspaceId, targetId) : null;
      if (target) this.assertSprintOpen(target);
      const tasks = new Map<string, MemoryRecord>();
      for (const id of taskIds) {
        const found = this.backend.getRecord(workspaceId, id);
        if (found) tasks.set(id, found);
      }
      const missing = taskIds.filter((id) => !tasks.has(id));
      if (missing.length > 0) {
        throw new MemoryError('not_found', 'Some task_ids are not records in this workspace.', {
          missing,
        });
      }
      const moved: MemoryRecord[] = [];
      const unchangedIds: string[] = [];
      for (const id of taskIds) {
        const task = tasks.get(id)!;
        if (task.type !== 'task') {
          throw new MemoryError(
            'sprint_rule_violation',
            `Only tasks can be in a sprint; "${task.title}" is a ${task.type}.`,
            { id },
          );
        }
        if ((task.sprintId ?? null) === targetId) {
          unchangedIds.push(id);
          continue;
        }
        this.assertNotArchived(task);
        const from = task.sprintId ? this.backend.getSprint(workspaceId, task.sprintId) : null;
        if (from && from.status === 'completed') {
          throw new MemoryError(
            'sprint_completed',
            `"${task.title}" is in the completed sprint "${from.name}", which is read-only.`,
            { id, sprintId: from.id },
          );
        }
        if (target) this.assertSprintTakesTasks(target, this.projectIdOf(workspaceId, id));
        moved.push(this.moveTask(workspaceId, actor, task, targetId, reason, now));
      }
      return { sprint: target, moved, unchangedIds };
    });
  }

  private sprintTasks(workspaceId: string, sprintId: string): MemoryRecord[] {
    return this.backend
      .listRecords(workspaceId, { sprintId, type: 'task', includeArchived: true })
      .map((record) => ({
        record,
        key: {
          rank: null,
          order: sortOrderOf(record),
          updated: record.updatedAt.getTime(),
          id: record.id,
        },
      }))
      .sort((left, right) => compareKeys('order', left.key, right.key))
      .map(({ record }) => record);
  }

  private plannedSprintsOf(workspaceId: string, projectId: string): MemorySprint[] {
    return this.backend
      .listSprints(workspaceId, { projectId })
      .filter((sprint) => sprint.status === 'planned');
  }

  /** The first planned sprint after `sprint` by position, if any. */
  private defaultNext(sprint: MemorySprint, planned: MemorySprint[]): MemorySprint | null {
    return (
      planned.find(
        (s) =>
          s.id !== sprint.id &&
          (s.position > sprint.position || (s.position === sprint.position && s.id > sprint.id)),
      ) ?? null
    );
  }

  private withCounts(sprint: MemorySprint, tasks: MemoryRecord[]): MemorySprintWithCounts {
    const byStatus = new Map<string, number>();
    for (const task of tasks) byStatus.set(task.status, (byStatus.get(task.status) ?? 0) + 1);
    return {
      ...sprint,
      counts: sprintCounts([...byStatus].map(([status, count]) => ({ status, count }))),
    };
  }

  private preview(
    sprint: MemorySprint,
    tasks: MemoryRecord[],
    planned: MemorySprint[],
  ): MemorySprintCompletionPreview {
    return {
      sprint: this.withCounts(sprint, tasks),
      unfinishedTasks: tasks.filter((task) => !isFinishedTaskStatus(task.status)),
      candidateNextSprints: planned.filter((s) => s.id !== sprint.id),
      defaultNextSprintId: this.defaultNext(sprint, planned)?.id ?? null,
    };
  }

  /** Read-only completion preview. Never writes. */
  previewSprintCompletion(workspaceId: string, sprintId: string): MemorySprintCompletionPreview {
    const id = normalizeMemoryId(sprintId, 'sprint_id');
    const sprint = this.loadSprint(workspaceId, id);
    return this.preview(
      sprint,
      this.sprintTasks(workspaceId, id),
      this.plannedSprintsOf(workspaceId, sprint.projectId),
    );
  }

  completeSprint(
    workspaceId: string,
    actor: Actor,
    input: MemorySprintCompleteInput,
  ): MemorySprintCompleteResult {
    const id = normalizeMemoryId(input?.sprintId, 'sprint_id');
    const unfinishedTo = input.unfinishedTo;
    if (
      unfinishedTo !== undefined &&
      unfinishedTo !== 'backlog' &&
      unfinishedTo !== 'next_sprint'
    ) {
      throw new MemoryError('validation_failed', 'unfinished_to must be backlog or next_sprint.', {
        field: 'unfinished_to',
      });
    }
    const nextId =
      input.nextSprintId === undefined || input.nextSprintId === null
        ? null
        : normalizeMemoryId(input.nextSprintId, 'next_sprint_id');
    const nextName =
      input.nextSprintName === undefined || input.nextSprintName === null
        ? null
        : normalizeSprintName(input.nextSprintName);
    if (nextId && nextName) {
      throw new MemoryError(
        'validation_failed',
        'Pass next_sprint_id or next_sprint_name, not both.',
        { field: 'next_sprint_id' },
      );
    }
    if (nextName) assertNoSecrets({ title: nextName, body: '', tags: [] });
    for (const [key, value] of [
      ['start_next', input.startNext],
      ['dry_run', input.dryRun],
    ] as const) {
      if (value !== undefined && typeof value !== 'boolean') {
        throw new MemoryError('validation_failed', `${key} must be true or false.`, {
          field: key,
        });
      }
    }
    const startNext = input.startNext === true;
    normalizeReason(input.reason, false);
    return this.write((now): MemorySprintCompleteResult => {
      const sprint = this.loadSprint(workspaceId, id);
      this.assertSprintOpen(sprint);
      if (sprint.status !== 'active') {
        throw new MemoryError(
          'sprint_rule_violation',
          `The sprint "${sprint.name}" is planned. Start it before completing it.`,
          { sprintId: sprint.id },
        );
      }
      const tasks = this.sprintTasks(workspaceId, id);
      const planned = this.plannedSprintsOf(workspaceId, sprint.projectId);
      const unfinished = tasks.filter((task) => !isFinishedTaskStatus(task.status));
      if (input.dryRun === true || (unfinished.length > 0 && unfinishedTo === undefined)) {
        return { completed: false, preview: this.preview(sprint, tasks, planned) };
      }

      // The next sprint: the one moved tasks go to and/or the one start_next starts.
      const needsNext = unfinishedTo === 'next_sprint' || startNext;
      let next: MemorySprint | null = null;
      if (needsNext) {
        if (nextId) {
          next = this.backend.getSprint(workspaceId, nextId);
          if (!next) {
            throw new MemoryError('not_found', 'No sprint with that id in this workspace.', {
              id: nextId,
            });
          }
          if (next.projectId !== sprint.projectId || next.id === sprint.id) {
            throw new MemoryError(
              'sprint_rule_violation',
              'next_sprint_id must be another sprint of the same project.',
              { field: 'next_sprint_id' },
            );
          }
          if (next.archivedAt || next.status !== 'planned') {
            throw new MemoryError(
              'sprint_rule_violation',
              `The sprint "${next.name}" is not planned, so it cannot be the next sprint.`,
              { field: 'next_sprint_id' },
            );
          }
        } else {
          next = this.defaultNext(sprint, planned);
          if (!next && nextName) {
            next = this.insertSprint(
              workspaceId,
              actor,
              {
                projectId: sprint.projectId,
                name: nextName,
                slug: sprintSlugFromName(nextName),
                goal: null,
                startsOn: null,
                endsOn: null,
                position: this.nextPosition(workspaceId, sprint.projectId),
              },
              now,
            );
          }
          if (!next) {
            throw new MemoryError(
              'validation_failed',
              'There is no planned sprint after this one. Pass next_sprint_name to create it, or next_sprint_id.',
              { field: 'next_sprint_name' },
            );
          }
        }
      }

      const moveTo = unfinishedTo === 'next_sprint' ? next!.id : null;
      const reasonText = sprintCompletedReason(sprint.name);
      const movedTaskIds: string[] = [];
      for (const task of unfinished) {
        this.moveTask(workspaceId, actor, task, moveTo, reasonText, now);
        movedTaskIds.push(task.id);
      }
      const byStatus: Record<string, number> = {};
      for (const task of tasks) byStatus[task.status] = (byStatus[task.status] ?? 0) + 1;
      const stats: MemorySprintCompletionStats = {
        total: tasks.length,
        done: tasks.filter((task) => task.status === 'done').length,
        unfinished: unfinished.length,
        moved_to: { sprint_id: moveTo, count: movedTaskIds.length },
        by_status: byStatus,
        started_at: sprint.startedAt ? sprint.startedAt.toISOString() : null,
        completed_at: now.toISOString(),
      };
      const completed = this.saveSprint(
        actor,
        sprint,
        { status: 'completed', completedAt: now, completionStats: stats },
        now,
      );
      if (startNext && next) {
        next = this.startLoaded(workspaceId, actor, next, now);
      }
      return {
        completed: true,
        sprint: completed,
        stats,
        nextSprint: needsNext ? next : null,
        movedTaskIds,
      };
    });
  }

  archiveSprint(
    workspaceId: string,
    actor: Actor,
    sprintId: string,
    reason: string,
  ): MemorySprintArchiveResult {
    const id = normalizeMemoryId(sprintId, 'sprint_id');
    const why = normalizeReason(reason, true)!;
    return this.write((now) => {
      const sprint = this.loadSprint(workspaceId, id);
      this.assertSprintOpen(sprint);
      if (sprint.status !== 'planned') {
        throw new MemoryError(
          'sprint_rule_violation',
          `Only planned sprints can be archived; "${sprint.name}" is ${sprint.status}.`,
          { sprintId: sprint.id },
        );
      }
      const movedTaskIds: string[] = [];
      for (const task of this.backend.listRecords(workspaceId, {
        sprintId: id,
        includeArchived: true,
      })) {
        this.moveTask(workspaceId, actor, task, null, sprintArchivedReason(sprint.name, why), now);
        movedTaskIds.push(task.id);
      }
      const archived = this.saveSprint(actor, sprint, { archivedAt: now }, now);
      return { sprint: archived, movedTaskIds };
    });
  }

  private countsFor(workspaceId: string, sprintId: string): MemorySprintWithCounts['counts'] {
    return this.withCounts({} as MemorySprint, this.sprintTasks(workspaceId, sprintId)).counts;
  }

  /** A project's sprints in position order, with live task counts. */
  listSprints(
    workspaceId: string,
    projectId: string,
    options: { includeArchived?: boolean } = {},
  ): MemorySprintWithCounts[] {
    const project = this.loadRecord(workspaceId, normalizeMemoryId(projectId, 'project_id'));
    if (project.type !== 'project') {
      throw new MemoryError(
        'validation_failed',
        `project_id must be a project; that record is a ${project.type}.`,
        { field: 'project_id' },
      );
    }
    return this.backend
      .listSprints(workspaceId, {
        projectId: project.id,
        includeArchived: options.includeArchived === true,
      })
      .map((sprint) => ({ ...sprint, counts: this.countsFor(workspaceId, sprint.id) }));
  }

  /** One sprint with its tasks, by id or by project and slug (slug ignores archived sprints). */
  getSprint(
    workspaceId: string,
    ref: { sprintId: string } | { projectId: string; slug: string },
  ): MemorySprintDetail {
    let sprint: MemorySprint;
    if ('sprintId' in ref && ref.sprintId !== undefined) {
      sprint = this.loadSprint(workspaceId, normalizeMemoryId(ref.sprintId, 'sprint_id'));
    } else {
      const { projectId, slug } = ref as { projectId: string; slug: string };
      const project = normalizeMemoryId(projectId, 'project_id');
      const wanted = normalizeSprintSlug(slug);
      const found = this.backend
        .listSprints(workspaceId, { projectId: project })
        .find((item) => item.slug === wanted);
      if (!found) {
        throw new MemoryError('not_found', `No sprint with slug "${wanted}" in that project.`, {
          slug: wanted,
        });
      }
      sprint = found;
    }
    const max = MEMORY_SPRINT_LIMITS.sprintTasksMax;
    const tasks = this.sprintTasks(workspaceId, sprint.id);
    return {
      sprint: this.withCounts(sprint, tasks),
      tasks: tasks.slice(0, max),
      tasksTruncated: tasks.length > max,
    };
  }

  /** Resolve the search sprint filters to a predicate. */
  private sprintFilter(
    workspaceId: string,
    projectId: string | null,
    sprintId: string | undefined,
    sprint: string | undefined,
  ): ((record: MemoryRecord) => boolean) | null {
    if (sprintId !== undefined && sprint !== undefined) {
      throw new MemoryError('validation_failed', 'Pass sprint_id or sprint, not both.', {
        field: 'sprint',
      });
    }
    if (sprintId !== undefined) {
      const id = normalizeMemoryId(sprintId, 'sprint_id');
      this.loadSprint(workspaceId, id);
      return (record) => record.sprintId === id;
    }
    if (sprint === undefined) return null;
    if (typeof sprint !== 'string' || sprint.trim().length === 0) {
      throw new MemoryError(
        'validation_failed',
        'sprint must be backlog, active or a sprint slug.',
        { field: 'sprint' },
      );
    }
    const value = sprint.trim();
    if (value === 'backlog') {
      return (record) => record.type === 'task' && !record.sprintId;
    }
    if (value === 'active') {
      const active = new Set(
        this.backend
          .listSprints(workspaceId, projectId ? { projectId } : {})
          .filter((item) => item.status === 'active')
          .map((item) => item.id),
      );
      return (record) => Boolean(record.sprintId) && active.has(record.sprintId!);
    }
    const slug = normalizeSprintSlug(value);
    if (!projectId) {
      throw new MemoryError(
        'validation_failed',
        'sprint as a slug needs project_id (slugs are unique within a project).',
        { field: 'sprint' },
      );
    }
    const found = this.backend
      .listSprints(workspaceId, { projectId })
      .find((item) => item.slug === slug);
    if (!found) {
      throw new MemoryError('validation_failed', `No sprint with slug "${slug}" in that project.`, {
        field: 'sprint',
      });
    }
    return (record) => record.sprintId === found.id;
  }
}
