/**
 * The memory rules, shared by every store: validation, optimistic concurrency,
 * revisions, the link rules, sprints, search and history. It runs on a
 * MemoryBackend; every write runs in one backend transaction, so it either
 * fully commits or leaves nothing behind.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import {
  compareHubs,
  compareSprints,
  type MemoryAssigneeUsage,
  type MemoryBackend,
  type MemoryRecordSummary,
} from './backend.js';
import {
  compareRecordSortKeys,
  recordFilterPredicate,
  recordPriorityRank,
  recordSortKey,
  recordSortOrder,
  type RecordFilter,
  type RecordFind,
} from './record-filter.js';
import {
  assertSprintDates,
  normalizeSprintDate,
  normalizeSprintGoal,
  normalizeSprintName,
  normalizeSprintPosition,
  normalizeSprintSlug,
  memorySprintLabel,
  parseSprintStatusFilter,
  sprintArchivedReason,
  sprintCompletedReason,
  sprintCounts,
  sprintMatchesStatusFilter,
  sprintSlugFromName,
} from './sprints.js';
import {
  addStatusCount,
  allowedTaskStatuses,
  getStatusCategory,
  defaultTaskStatusForProject,
  hasCustomStatuses,
  isFinishedTaskStatus,
  mergeStatusColumns,
  projectStatusColumns,
  resolveProjectStatuses,
} from './statuses.js';
import { normalizeHubDisplayOrder, normalizeHubFilter, normalizeHubSlug } from './hubs.js';
import { buildHubIndex, type HubIndexPage } from './hub-index.js';
import {
  MEMORY_LINK_IN_LABELS,
  MEMORY_LINK_OUT_LABELS,
  graphEdge,
  graphEdges,
  normalizeGraphDepth,
  normalizeLinkTypes,
  normalizeRecordTypes,
  walkGraph,
} from './graph.js';
import { blobSha256, type BlobStore } from './blob-store.js';
import {
  WORKSPACE_FILE_LIMITS,
  externalFileView,
  fileFindFromOptions,
  isTextMimeType,
  normalizeFileId,
  normalizeFileInput,
  normalizeFileLink,
  readFileText,
  sourceFileId,
  type FileAddInput,
  type FileAddResult,
  type FileCitation,
  type FileCitationOrigin,
  type FileCitationResult,
  type FileCitations,
  type FileCitationsOptions,
  type FileCiteInput,
  type FileCiteResult,
  type FileContent,
  type FileLinkInput,
  type FileListOptions,
  type FileListResult,
  type FileText,
  type FileTextOptions,
  type RecordFile,
  type WorkspaceFile,
} from './files.js';
import { externalFileUrlKey } from './file-hosting.js';
import { buildLintReport, type LintRecord } from './lint.js';
import { deriveMemorySpace, normalizeSpaceFilter } from './space.js';
import { memorySprintUrl, normalizeWebBaseUrl, recordUrl } from './urls.js';
import {
  WikilinkNames,
  distinctWikilinks,
  findMention,
  memoryRecordNames,
  parseWikilinks,
  wikilinkRef,
  type Wikilink,
} from './wikilinks.js';
import {
  MEMORY_ARCHIVED_STATUS,
  MEMORY_DEFAULT_STATUS,
  MEMORY_GRAPH_LIMITS,
  MEMORY_LIMITS,
  MEMORY_LINK_TYPES,
  MEMORY_LINT_LIMITS,
  MEMORY_MANUAL_LINK_TYPES,
  MEMORY_RECORD_TYPES,
  MEMORY_BATCH_ACTIONS,
  MEMORY_NO_PRIORITY,
  MEMORY_SPRINT_LIMITS,
  MEMORY_STATUSES_BY_TYPE,
  MEMORY_TASK_PRIORITIES,
  MEMORY_TYPES_WITH_ARCHIVED_STATUS,
  MemoryError,
  isMemoryError,
  type CommitChangeInput,
  type CommitResult,
  type MemoryArchiveChange,
  type MemoryAssigneeInput,
  type MemoryAssigneeOption,
  type MemoryBatchInput,
  type MemoryBatchItem,
  type MemoryBatchOperation,
  type MemoryBatchOperationResult,
  type MemoryBatchResult,
  type MemoryBoard,
  type MemoryBoardInput,
  type MemoryBoardTask,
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
  type MemorySpace,
  type MemorySprint,
  type MemorySprintArchiveResult,
  type MemorySprintAssignResult,
  type MemorySprintCompleteInput,
  type MemorySprintCompleteResult,
  type MemorySprintCompletionPreview,
  type MemorySprintCompletionStats,
  type MemorySprintCreateInput,
  type MemorySprintDetail,
  type MemorySprintListScope,
  type MemorySprintMergeInput,
  type MemorySprintMergeResult,
  type MemorySprintPatch,
  type MemorySprintRef,
  type MemorySprintWithCounts,
  type MemoryStatusColumn,
  type MemorySummary,
  type MemorySummaryOptions,
  type MemoryUnarchiveChange,
  type MemoryUnlinkChange,
  type MemoryUpdateChange,
  type MemoryUpdatePatch,
  type MemoryHub,
  type MemoryHubAddInput,
  type MemoryHubAddResult,
  type MemoryHubEntry,
  type MemoryHubFilter,
  type MemoryHubIndex,
  type MemoryHubIndexLinkCounts,
  type MemoryHubIndexOptions,
  type MemoryHubListOptions,
  type MemoryHubRemoveInput,
  type MemoryHubRemoveResult,
  type MemoryBacklink,
  type MemoryBacklinks,
  type MemoryBacklinksOptions,
  type MemoryGraph,
  type MemoryGraphNode,
  type MemoryGraphOptions,
  type MemoryGraphRecord,
  type MemoryLintOptions,
  type MemoryLintReport,
  type MemoryPath,
  type MemoryPathOptions,
  type MemoryUnresolvedLink,
  type MemoryUnresolvedReason,
} from './types.js';
import {
  applyUpdatePatch,
  assertNoSecrets,
  assertUpdatePatchShape,
  isMemoryLinkType,
  isMemoryRecordType,
  dedupeProjectKey,
  deriveProjectKey,
  looksLikeMemoryRef,
  memoryNameKey,
  normalizeAssigneeInput,
  normalizeExpectedRevision,
  normalizeMemoryId,
  normalizeProjectKey,
  parseMemoryRecordRef,
  normalizeReason,
  normalizeStatus,
  normalizeTags,
  normalizeTaskTextFilter,
  normalizeUpdatedSince,
  validateCreate,
  type NormalizedActor,
  type NormalizedAssignee,
} from './validate.js';

/** The reason stored on the contains link written by create with parentProjectId. */
export const CREATED_IN_PROJECT_REASON = 'Created inside this project.';
/** The reasons stored on `mentions` links the engine adds and removes. */
export const WIKILINK_ADDED_REASON = 'Wikilink in the body.';
export const WIKILINK_REMOVED_REASON =
  'The wikilink is no longer in the body or no longer resolves.';

/** The reason stored when a source stops naming a File in `fields.file_id`. */
export const SOURCE_FILE_CHANGED_REASON = 'The source no longer names this File.';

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
    ...(record.aliases?.length ? { aliases: record.aliases } : {}),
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
    // Aliases, keys and linked assignees only when set, so older snapshots hash the same.
    ...(record.aliases?.length ? { aliases: record.aliases } : {}),
    ...(record.type === 'project' && record.key ? { key: record.key } : {}),
    ...(record.assigneeUserId ? { assignee_user_id: record.assigneeUserId } : {}),
    ...(record.assigneeAgentConnectionId
      ? { assignee_agent_connection_id: record.assigneeAgentConnectionId }
      : {}),
  };
}

/** Record columns that are not content: key and linked assignee. */
type RecordExtras = Partial<
  Pick<MemoryRecord, 'key' | 'assigneeUserId' | 'assigneeAgentConnectionId'>
>;

/** Default stored reasons for writes whose reason is optional (the action name). */
export const MEMORY_DEFAULT_REASONS = {
  link: 'link',
  sprint_create: 'sprint_create',
  sprint_start: 'sprint_start',
  sprint_assign: 'sprint_assign',
  sprint_merge: 'sprint_merge',
} as const;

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

/** Where a wikilink's target is looked up: the backend, or records already loaded. */
interface WikilinkSource {
  names: WikilinkNames;
  byId(id: string): Promise<MemoryRecord | null>;
  byNumber(number: number): Promise<MemoryRecord | null>;
  /** Keys of the workspace's projects, archived included. */
  projectKeys(): Promise<ReadonlySet<string>>;
}

interface ResolvedWikilinks {
  /** Records the body names, by id, without the record itself. */
  targets: Map<string, MemoryRecord>;
  unresolved: MemoryUnresolvedLink[];
}

/** What naming records in a graph read or a lint report needs, loaded once. */
interface GraphContext {
  hubIds: ReadonlySet<string>;
  /** Record id to the project that contains it. */
  parentOf: ReadonlyMap<string, string>;
}

function optionalFlag(value: unknown, field: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') {
    throw new MemoryError('validation_failed', `${field} must be true or false.`, { field });
  }
  return value;
}

type CursorMode = 'rank' | 'order' | 'recent' | 'priority';
interface SearchCursor {
  m: CursorMode;
  r?: number;
  o?: number | null;
  p?: number;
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
  if (mode === 'priority' && (typeof cursor.p !== 'number' || !Number.isInteger(cursor.p))) {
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
  priority?: number;
  updated: number;
  id: string;
}

/** Negative when `left` comes first in the result order for `mode`. */
function compareKeys(mode: CursorMode, left: SortKey, right: SortKey): number {
  if (mode === 'rank' && left.rank !== right.rank) {
    return (right.rank ?? 0) - (left.rank ?? 0);
  }
  if (mode === 'priority' && left.priority !== right.priority) {
    return (left.priority ?? 0) - (right.priority ?? 0);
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

/** Task id to its project, for tasks of projects that define their own statuses. */
type CustomStatusProjects = ReadonlyMap<string, MemoryRecord>;

/** At most this many ids go to `listRecords({ ids })` in one call. */
const LOCAL_ID_LIST_MAX = 500;

/** Records loaded at a time when a page is filtered by space after the backend's query. */
const SPACE_SCAN_BATCH = 200;

/** A local workspace member a task can be assigned to. Hosts that have people pass them in. */
export interface MemoryMember {
  userId: string;
  name: string;
}

/** An Agent connection that can be assigned tasks. */
export interface MemoryAgent {
  agentConnectionId: string;
  name: string;
}

/** A list given directly, or looked up per workspace (sync or async). */
export type MemoryDirectory<T> =
  readonly T[] | ((workspaceId: string) => readonly T[] | Promise<readonly T[]>);

export interface MemoryEngineOptions {
  /** Clock override for tests. The default clock never repeats or goes backwards. */
  now?: () => Date;
  /** Id generator override for tests. Must return lower-case uuids. */
  newId?: () => string;
  /**
   * The web app origin (and optional path) records and sprints link to, e.g.
   * https://unisoul.example. Without it, responses carry no `url`.
   */
  webBaseUrl?: string;
  /**
   * Workspace members tasks can be assigned to (kind `member`): a list, or a
   * lookup per workspace. Local memory has none by default, so assignees are
   * Agents or text.
   */
  members?: MemoryDirectory<MemoryMember>;
  /**
   * The Agents tasks can be assigned to, per workspace. When given, an Agent
   * assignee must be on it (else `validation_failed`), its name comes from it, and the
   * assignees list shows these Agents. Without it any Agent id is accepted and
   * named from the call or from earlier writes (local memory).
   */
  agents?: MemoryDirectory<MemoryAgent>;
  /**
   * Called once at the start of each write operation (a batch counts as one)
   * with the workspace and the calling actor. Throw to refuse the write (for
   * example a `MemoryError` or an access-policy error). Return an actor to
   * write as instead, for example with the person behind an Agent filled in.
   */
  authorizeWrite?: (
    workspaceId: string,
    actor: NormalizedActor,
  ) => NormalizedActor | void | Promise<NormalizedActor | void>;
  /**
   * Where File bytes live. Without it, Files can be listed and cited but not
   * added or read. The local stores set a default.
   */
  blobs?: BlobStore;
}

export class MemoryEngine {
  private lastTick = 0;
  private readonly clock: (() => Date) | undefined;
  private readonly newId: () => string;
  readonly webBaseUrl: string | null;
  private readonly members: MemoryEngineOptions['members'];
  private readonly agents: MemoryEngineOptions['agents'];
  private readonly authorizeWriteHook: MemoryEngineOptions['authorizeWrite'];
  private readonly blobs: BlobStore | undefined;
  /** The transaction handle of the write running in this async context. */
  private readonly txContext = new AsyncLocalStorage<MemoryBackend>();
  /** Set while a public operation runs, so nested calls skip the queue and the write check. */
  private readonly opContext = new AsyncLocalStorage<{ authorized?: Actor }>();
  /** Settles when the last queued operation has (serial backends). */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly inFlight = new Set<Promise<unknown>>();

  constructor(
    readonly backend: MemoryBackend,
    options: MemoryEngineOptions = {},
  ) {
    this.clock = options.now;
    this.newId = options.newId ?? (() => randomUUID());
    this.webBaseUrl =
      options.webBaseUrl === undefined || options.webBaseUrl === null
        ? null
        : normalizeWebBaseUrl(options.webBaseUrl);
    this.members = options.members;
    this.agents = options.agents;
    this.authorizeWriteHook = options.authorizeWrite;
    this.blobs = options.blobs;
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

  /** The backend, or the open transaction when called inside a write. */
  private get db(): MemoryBackend {
    return this.txContext.getStore() ?? this.backend;
  }

  /**
   * Run `fn` in one backend transaction. A write inside a write joins the open
   * transaction, so a batch is all-or-nothing.
   */
  private write<T>(workspaceId: string, fn: (now: Date) => Promise<T>): Promise<T> {
    return this.inTransaction(workspaceId, () => fn(this.tick()));
  }

  /** `write` without taking a timestamp: for a batch, whose operations each take one. */
  private async inTransaction<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    if (this.txContext.getStore()) {
      return fn();
    }
    return this.backend.transaction(workspaceId, (tx) => this.txContext.run(tx, fn));
  }

  /**
   * Run one public operation. On a `serial` backend operations run one at a
   * time in call order, reads included, so no read sees another call's
   * uncommitted writes and two writes never share a transaction. An operation
   * called from inside another runs directly.
   */
  private op<T>(fn: () => Promise<T>): Promise<T> {
    if (this.opContext.getStore()) {
      return fn();
    }
    const start = (): Promise<T> => this.opContext.run({}, fn);
    let result: Promise<T>;
    if ((this.backend.concurrency ?? 'serial') === 'serial') {
      result = this.queue.then(start, start);
      this.queue = result.then(
        () => undefined,
        () => undefined,
      );
    } else {
      result = start();
    }
    this.inFlight.add(result);
    const done = (): void => {
      this.inFlight.delete(result);
    };
    result.then(done, done);
    return result;
  }

  /** Settles once every operation started so far has settled. */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.inFlight]);
  }

  // ------------------------------------------------------------- record writes

  async commitChange(
    workspaceId: string,
    actor: Actor,
    input: CommitChangeInput,
  ): Promise<CommitResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      return await this.presentCommit(
        workspaceId,
        await this.commitRaw(workspaceId, actor, input?.change),
      );
    });
  }

  private async commitRaw(
    workspaceId: string,
    actor: Actor,
    change: CommitChangeInput['change'],
  ): Promise<CommitResult> {
    if (!change || typeof change !== 'object') {
      throw new MemoryError('validation_failed', 'change is required.', { field: 'change' });
    }
    switch (change.kind) {
      case 'create': {
        // A task's status depends on its project, which is read inside the write.
        const inProject =
          change.type === 'task' &&
          change.parentProjectId !== undefined &&
          change.parentProjectId !== null;
        const content = validateCreate(inProject ? { ...change, status: undefined } : change);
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
        const key =
          change.key === undefined || change.key === null
            ? null
            : normalizeProjectKey(change.key, 'key');
        if (key && content.type !== 'project') {
          throw new MemoryError('validation_failed', 'key is only for projects.', {
            field: 'key',
          });
        }
        const assignee = this.assigneeArg(content.type, change.assignee, content.fields);
        if (change.parentProjectId === undefined || change.parentProjectId === null) {
          return await this.write(workspaceId, async (now) => {
            if (sprintId) {
              this.assertSprintTakesTasks(await this.loadSprint(workspaceId, sprintId), null);
            }
            return await this.create(workspaceId, actor, content, sprintId, now, { key, assignee });
          });
        }
        const parentId = await this.recordId(
          workspaceId,
          change.parentProjectId,
          'parent_project_id',
        );
        if (content.type === 'project') {
          throw new MemoryError(
            'link_rule_violation',
            'A project cannot be inside another project. A project contains tasks, notes and decisions.',
            { field: 'parent_project_id' },
          );
        }
        return await this.write(
          workspaceId,
          async (now) =>
            await this.createInProject(
              workspaceId,
              actor,
              content,
              parentId,
              sprintId,
              now,
              assignee,
              change.status,
            ),
        );
      }
      case 'update': {
        let update: MemoryUpdateChange = change;
        if (change.assignee !== undefined) {
          // The assignee may come on the change itself (the hosted API shape) or in the patch.
          if (
            change.patch &&
            typeof change.patch === 'object' &&
            (change.patch as MemoryUpdatePatch).assignee !== undefined
          ) {
            throw new MemoryError(
              'validation_failed',
              'Pass assignee on the change or in patch, not both.',
              { field: 'assignee' },
            );
          }
          update = {
            ...change,
            patch: { ...(change.patch ?? {}), assignee: change.assignee },
            assignee: undefined,
          };
        }
        const id = await this.recordId(workspaceId, update.id, 'id');
        const expected = normalizeExpectedRevision(update.expectedRevision, true)!;
        const reason = normalizeReason(update.reason, true)!;
        const moveSprint = update.sprintId !== undefined;
        const targetSprintId =
          update.sprintId === undefined || update.sprintId === null
            ? null
            : normalizeMemoryId(update.sprintId, 'sprint_id');
        const patchEmpty =
          update.patch === undefined ||
          (typeof update.patch === 'object' &&
            update.patch !== null &&
            !Array.isArray(update.patch) &&
            Object.values(update.patch).every((value) => value === undefined));
        if (!(moveSprint && patchEmpty)) {
          assertUpdatePatchShape(update.patch);
        }
        return await this.write(workspaceId, async (now) =>
          moveSprint
            ? await this.updateWithSprint(
                workspaceId,
                actor,
                id,
                expected,
                reason,
                patchEmpty ? null : update.patch!,
                targetSprintId,
                now,
              )
            : await this.update(workspaceId, actor, id, expected, reason, update, now),
        );
      }
      case 'archive':
      case 'unarchive': {
        const id = await this.recordId(workspaceId, change.id, 'id');
        const expected = normalizeExpectedRevision(change.expectedRevision, false);
        const reason = normalizeReason(change.reason, true)!;
        return await this.write(
          workspaceId,
          async (now) =>
            await this.setArchived(workspaceId, actor, id, expected, reason, change, now),
        );
      }
      case 'link': {
        const ends = await this.parseLinkEnds(workspaceId, change);
        const reason = normalizeReason(change.reason, false);
        if (change.replaceParent !== undefined && typeof change.replaceParent !== 'boolean') {
          throw new MemoryError('validation_failed', 'replaceParent must be true or false.', {
            field: 'replaceParent',
          });
        }
        return await this.write(
          workspaceId,
          async (now) =>
            await this.link(
              workspaceId,
              actor,
              ends,
              reason,
              change.replaceParent === true,
              change.status,
              now,
            ),
        );
      }
      case 'unlink': {
        const ends = await this.parseLinkEnds(workspaceId, change);
        const reason = normalizeReason(change.reason, true)!;
        return await this.write(
          workspaceId,
          async (now) => await this.unlink(workspaceId, actor, ends, reason, change.status, now),
        );
      }
      default:
        throw new MemoryError(
          'validation_failed',
          'change.kind must be one of: create, update, archive, unarchive, link, unlink.',
          { field: 'change.kind' },
        );
    }
  }

  // ------------------------------------------------------------ refs and views

  /**
   * A record id from a uuid, `KEY-n`, `#n`, `n` or a project key. Numbers are
   * unique per workspace, so a ref with an old project key still finds the record.
   */
  async recordId(workspaceId: string, value: unknown, field: string): Promise<string> {
    return this.op(async () => {
      const ref = parseMemoryRecordRef(value, field);
      if ('id' in ref) return ref.id;
      if ('projectKey' in ref) {
        const project = (
          await this.db.listRecords(workspaceId, { type: 'project', includeArchived: true })
        ).find((record) => record.key === ref.projectKey);
        if (!project) {
          throw new MemoryError(
            'not_found',
            `No project with the key ${ref.projectKey} in this workspace.`,
            { field, key: ref.projectKey },
          );
        }
        return project.id;
      }
      const found = await this.db.getRecordByNumber(workspaceId, ref.number);
      if (!found) {
        throw new MemoryError(
          'not_found',
          `No memory record numbered ${ref.number} in this workspace.`,
          {
            field,
            number: ref.number,
          },
        );
      }
      return found.id;
    });
  }

  /** The readable ref: `<project key>-<number>` inside a project, else `#<number>`. */
  /** `recordId` for each value, duplicates dropped, first-seen order. */
  private async recordIds(
    workspaceId: string,
    values: readonly unknown[],
    field: string,
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const value of values) {
      const id = await this.recordId(workspaceId, value, field);
      if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  private async presentAll(
    workspaceId: string,
    records: readonly MemoryRecord[],
  ): Promise<MemoryRecord[]> {
    const out: MemoryRecord[] = [];
    const hubIds = await this.urlHubIds(workspaceId);
    for (const record of records) out.push(await this.present(workspaceId, record, hubIds));
    return out;
  }

  private async presentSprints<T extends MemorySprint>(
    workspaceId: string,
    sprints: readonly T[],
  ): Promise<T[]> {
    const out: T[] = [];
    for (const sprint of sprints) out.push(await this.presentSprint(workspaceId, sprint));
    return out;
  }

  private async refOf(workspaceId: string, record: MemoryRecord): Promise<string | null> {
    if (record.number === null || record.number === undefined) return null;
    if (record.type !== 'project') {
      const parentId = await this.projectIdOf(workspaceId, record.id);
      const parent = parentId ? await this.db.getRecord(workspaceId, parentId) : null;
      if (parent?.key) return `${parent.key}-${record.number}`;
    }
    return `#${record.number}`;
  }

  /** Ids of the workspace's Knowledge Hubs, archived ones included. */
  private async hubIds(workspaceId: string): Promise<ReadonlySet<string>> {
    const hubs = this.db.listHubs ? await this.db.listHubs(workspaceId) : [];
    return new Set(hubs.map((hub) => hub.recordId));
  }

  /** `hubIds` for building record urls; not loaded when this store sets none. */
  private async urlHubIds(workspaceId: string): Promise<ReadonlySet<string>> {
    return this.webBaseUrl ? await this.hubIds(workspaceId) : new Set();
  }

  /**
   * A record as callers see it: with its ref and, when configured, its url.
   * Pass `hubIds` when presenting several, so hubs are looked up once.
   */
  async present(
    workspaceId: string,
    record: MemoryRecord,
    hubIds?: ReadonlySet<string>,
  ): Promise<MemoryRecord> {
    return this.op(async () => {
      const out: MemoryRecord = { ...record, ref: await this.refOf(workspaceId, record) };
      if (this.webBaseUrl) {
        const isCompanyHub = hubIds
          ? hubIds.has(record.id)
          : Boolean(await this.db.getHub?.(workspaceId, record.id));
        out.url = recordUrl(this.webBaseUrl, record.id, { isCompanyHub });
      }
      return out;
    });
  }

  private async presentCommit(workspaceId: string, result: CommitResult): Promise<CommitResult> {
    return { ...result, record: await this.present(workspaceId, result.record) };
  }

  /** A sprint as callers see it: with its label and, when configured, its url. */
  async presentSprint<T extends MemorySprint>(workspaceId: string, sprint: T): Promise<T> {
    return this.op(async () => {
      let first = false;
      if (sprint.status === 'planned' && !sprint.archivedAt) {
        const planned = await this.plannedSprintsOf(workspaceId, sprint.projectId ?? null);
        first = planned[0]?.id === sprint.id;
      }
      const out: T = { ...sprint, label: memorySprintLabel(sprint.status, first) };
      if (this.webBaseUrl) out.url = memorySprintUrl(this.webBaseUrl, sprint);
      return out;
    });
  }

  private async memberList(workspaceId: string): Promise<readonly MemoryMember[]> {
    const members =
      typeof this.members === 'function' ? await this.members(workspaceId) : this.members;
    return members ?? [];
  }

  private async agentList(workspaceId: string): Promise<readonly MemoryAgent[] | null> {
    if (this.agents === undefined) return null;
    return typeof this.agents === 'function' ? await this.agents(workspaceId) : this.agents;
  }

  /**
   * The actor a write runs as, after the host's `authorizeWrite` check. Runs the
   * check once per operation: writes nested in a batch reuse the first result.
   */
  private async authorize(workspaceId: string, actor: Actor): Promise<Actor> {
    if (!this.authorizeWriteHook) return actor;
    const context = this.opContext.getStore();
    if (context?.authorized) return context.authorized;
    const result = (await this.authorizeWriteHook(workspaceId, actor)) ?? actor;
    if (context) context.authorized = result;
    return result;
  }

  /**
   * Validate an `assignee` argument for a record of `type`. Returns undefined
   * when the call does not touch the assignee.
   */
  private assigneeArg(
    type: MemoryRecordType,
    value: MemoryAssigneeInput | undefined,
    fields: Record<string, unknown> | undefined,
  ): NormalizedAssignee | undefined {
    if (value === undefined) return undefined;
    if (type !== 'task') {
      throw new MemoryError(
        'validation_failed',
        `Only tasks have an assignee; this is a ${type}.`,
        {
          field: 'assignee',
        },
      );
    }
    if (fields && fields.assignee !== undefined) {
      throw new MemoryError('validation_failed', 'Pass assignee or fields.assignee, not both.', {
        field: 'assignee',
      });
    }
    return normalizeAssigneeInput(value);
  }

  /** The stored columns for an assignee: the name in fields.assignee and at most one link. */
  private async resolveAssignee(
    workspaceId: string,
    assignee: NormalizedAssignee,
  ): Promise<{ name: string | null; userId: string | null; agentId: string | null }> {
    switch (assignee.kind) {
      case 'none':
        return { name: null, userId: null, agentId: null };
      case 'text':
        return { name: assignee.name, userId: null, agentId: null };
      case 'member': {
        const member = (await this.memberList(workspaceId)).find(
          (item) => item.userId.toLowerCase() === assignee.id,
        );
        if (!member) {
          throw new MemoryError(
            'validation_failed',
            'assignee.user_id is not a member of this workspace. Assign an Agent or a name instead.',
            { field: 'assignee.user_id' },
          );
        }
        return { name: assignee.name ?? member.name, userId: assignee.id, agentId: null };
      }
      default: {
        const agents = await this.agentList(workspaceId);
        if (agents) {
          const agent = agents.find((item) => item.agentConnectionId === assignee.id);
          if (!agent) {
            throw new MemoryError(
              'validation_failed',
              'assignee.agent_connection_id is not an Agent in this workspace. Assign a member, another Agent or a name instead.',
              { field: 'assignee.agent_connection_id' },
            );
          }
          return {
            name: agent.name.slice(0, MEMORY_LIMITS.assigneeMax),
            userId: null,
            agentId: assignee.id,
          };
        }
        const known =
          (await this.db.listRevisionAgents(workspaceId)).find(
            (agent) => agent.agentConnectionId === assignee.id,
          )?.name ??
          (
            await this.firstRecords(workspaceId, {
              type: 'task',
              includeArchived: true,
              assigneeAgentConnectionId: assignee.id,
            })
          )[0]?.fields.assignee;
        const name = assignee.name ?? (typeof known === 'string' ? known : null);
        if (!name) {
          throw new MemoryError(
            'validation_failed',
            'assignee.name is needed for an Agent this memory has not seen yet.',
            { field: 'assignee.name' },
          );
        }
        return {
          name: name.slice(0, MEMORY_LIMITS.assigneeMax),
          userId: null,
          agentId: assignee.id,
        };
      }
    }
  }

  /** Apply an assignee to content and extras. */
  private async applyAssignee(
    workspaceId: string,
    content: MemoryRecordContent,
    extras: RecordExtras,
    assignee: NormalizedAssignee,
  ): Promise<void> {
    const resolved = await this.resolveAssignee(workspaceId, assignee);
    const fields = { ...content.fields };
    if (resolved.name === null) delete fields.assignee;
    else fields.assignee = resolved.name;
    content.fields = fields;
    extras.assigneeUserId = resolved.userId;
    extras.assigneeAgentConnectionId = resolved.agentId;
  }

  /** Keys of every project in the workspace except `exceptId`, archived included. */
  private async projectKeys(workspaceId: string, exceptId: string | null): Promise<Set<string>> {
    const projects = await this.db.listRecords(workspaceId, {
      type: 'project',
      includeArchived: true,
    });
    return new Set(
      projects
        .filter((project) => project.id !== exceptId && project.key)
        .map((project) => project.key!),
    );
  }

  private async projectKeyTaken(
    workspaceId: string,
    key: string,
    exceptId: string | null,
  ): Promise<boolean> {
    return (await this.projectKeys(workspaceId, exceptId)).has(key);
  }

  private async loadRecord(workspaceId: string, id: string): Promise<MemoryRecord> {
    const found = await this.db.getRecord(workspaceId, id);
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

  private async writeRevision(
    workspaceId: string,
    actor: Actor,
    record: MemoryRecord,
    kind: MemoryRevisionKind,
    reason: string | null,
    now: Date,
  ): Promise<void> {
    const snapshot = snapshotOf(record);
    await this.db.insertRevision(workspaceId, {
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

  private async create(
    workspaceId: string,
    actor: Actor,
    input: MemoryRecordContent,
    sprintId: string | null,
    now: Date,
    options: { key?: string | null; assignee?: NormalizedAssignee | undefined } = {},
  ): Promise<CommitResult> {
    const content: MemoryRecordContent = { ...input };
    const extras: RecordExtras = {};
    if (content.type === 'project') {
      if (options.key) {
        if (await this.projectKeyTaken(workspaceId, options.key, null)) {
          throw new MemoryError(
            'validation_failed',
            `Another project already uses the key ${options.key}. Pick another key.`,
            { field: 'key' },
          );
        }
        extras.key = options.key;
      } else {
        const taken = await this.projectKeys(workspaceId, null);
        extras.key = dedupeProjectKey(deriveProjectKey(content.title), (key) => taken.has(key));
      }
    }
    if (options.assignee) {
      await this.applyAssignee(workspaceId, content, extras, options.assignee);
    }
    const record: MemoryRecord = {
      id: this.newId(),
      workspaceId,
      ...content,
      number: await this.db.allocateRecordNumber(workspaceId),
      key: extras.key ?? null,
      assigneeUserId: extras.assigneeUserId ?? null,
      assigneeAgentConnectionId: extras.assigneeAgentConnectionId ?? null,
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
    await this.db.insertRecord(record);
    await this.writeRevision(workspaceId, actor, record, 'create', null, now);
    await this.syncSourceFile(workspaceId, actor, null, record, now);
    const unresolved = await this.syncMentions(workspaceId, actor, record, now);
    await this.linkMentionsOf(workspaceId, actor, record, memoryRecordNames(record), now);
    return { record, revision: record.revision, ...unresolved };
  }

  /**
   * Create a task, note or decision inside a project: the parent is checked
   * with the link rules, then the record, its revision 1 and the active
   * contains link are written together. The parent's revision is not bumped.
   */
  private async createInProject(
    workspaceId: string,
    actor: Actor,
    content: MemoryRecordContent,
    parentId: string,
    sprintId: string | null,
    now: Date,
    assignee?: NormalizedAssignee,
    status?: string,
  ): Promise<CommitResult> {
    if (sprintId) {
      this.assertSprintTakesTasks(await this.loadSprint(workspaceId, sprintId), parentId);
    }
    const parent = await this.loadRecord(workspaceId, parentId);
    this.assertNotArchived(parent);
    this.assertCanContain(parent, content.type);
    const placed =
      content.type === 'task'
        ? { ...content, status: normalizeStatus('task', status, parent) }
        : content;
    const created = await this.create(workspaceId, actor, placed, sprintId, now, { assignee });
    const link = await this.insertLink(
      workspaceId,
      actor,
      { fromId: parent.id, toId: created.record.id, linkType: 'contains' },
      CREATED_IN_PROJECT_REASON,
      now,
    );
    return { ...created, link };
  }

  private async saveRecord(
    actor: Actor,
    current: MemoryRecord,
    next: MemoryRecordContent,
    archived: 'keep' | 'set' | 'clear',
    now: Date,
    sprint: { id: string | null } | null = null,
    extras: RecordExtras = {},
  ): Promise<MemoryRecord> {
    const record: MemoryRecord = {
      ...current,
      ...extras,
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
    delete record.aliases;
    if (next.aliases?.length) record.aliases = next.aliases;
    await this.db.updateRecord(record);
    return record;
  }

  private async update(
    workspaceId: string,
    actor: Actor,
    id: string,
    expected: number,
    reason: string,
    change: MemoryUpdateChange,
    now: Date,
  ): Promise<CommitResult> {
    const current = await this.loadRecord(workspaceId, id);
    this.assertRevision(current, expected);
    this.assertNotArchived(current);
    const { next, extras } = await this.patched(workspaceId, current, change.patch!);
    const record = await this.saveRecord(actor, current, next, 'keep', now, null, extras);
    await this.writeRevision(workspaceId, actor, record, 'update', reason, now);
    await this.syncSourceFile(workspaceId, actor, sourceFileId(current), record, now);
    const unresolved = await this.updateMentions(workspaceId, actor, current, record, now);
    return { record, revision: record.revision, ...unresolved };
  }

  /** Content and extras after an update patch: fields, key and assignee rules applied. */
  private async patched(
    workspaceId: string,
    current: MemoryRecord,
    patch: MemoryUpdatePatch,
  ): Promise<{ next: MemoryRecordContent; extras: RecordExtras }> {
    const project =
      current.type === 'task' && patch.status !== undefined
        ? await this.projectOf(workspaceId, current.id)
        : null;
    const next = applyUpdatePatch(contentOf(current), patch, project);
    if (current.type === 'project' && patch.fields?.statuses !== undefined) {
      await this.assertStatusesUnused(workspaceId, current, next);
    }
    const extras: RecordExtras = {};
    if (patch.key !== undefined) {
      if (current.type !== 'project') {
        throw new MemoryError('validation_failed', 'key is only for projects.', {
          field: 'patch.key',
        });
      }
      const key = normalizeProjectKey(patch.key, 'patch.key');
      if (await this.projectKeyTaken(workspaceId, key, current.id)) {
        throw new MemoryError(
          'validation_failed',
          `Another project already uses the key ${key}. Pick another key.`,
          { field: 'patch.key' },
        );
      }
      extras.key = key;
    }
    const fieldsPatch = patch.fields as Record<string, unknown> | undefined;
    const assignee = this.assigneeArg(current.type, patch.assignee, fieldsPatch);
    if (assignee) {
      await this.applyAssignee(workspaceId, next, extras, assignee);
    } else if (fieldsPatch && fieldsPatch.assignee !== undefined) {
      // Free text (or null) through fields.assignee drops any link.
      extras.assigneeUserId = null;
      extras.assigneeAgentConnectionId = null;
    }
    return { next, extras };
  }

  /**
   * Refuse a status list that leaves out a status the project's tasks have now.
   * Archived tasks hold `archived`, so they never block; unarchive deals with a
   * status that has gone since.
   */
  private async assertStatusesUnused(
    workspaceId: string,
    project: MemoryRecord,
    next: MemoryRecordContent,
  ): Promise<void> {
    const allowed = allowedTaskStatuses(next);
    const inUse: Record<string, number> = {};
    for (const task of await this.findRecordsLocally(workspaceId, {
      type: 'task',
      parentId: project.id,
    })) {
      if (!allowed.includes(task.status)) addStatusCount(inUse, task.status, 1);
    }
    const statuses = Object.keys(inUse);
    if (statuses.length === 0) return;
    const list = statuses
      .map((status) => `${status} (${inUse[status]} ${inUse[status] === 1 ? 'task' : 'tasks'})`)
      .join(', ');
    throw new MemoryError(
      'validation_failed',
      `fields.statuses leaves out statuses that tasks in "${project.title}" still have: ${list}. Keep them, move those tasks to another status, then remove them.`,
      { field: 'fields.statuses', inUse },
    );
  }

  private async setArchived(
    workspaceId: string,
    actor: Actor,
    id: string,
    expected: number | null,
    reason: string,
    change: MemoryArchiveChange | MemoryUnarchiveChange,
    now: Date,
  ): Promise<CommitResult> {
    const current = await this.loadRecord(workspaceId, id);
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
        const earlier = (await this.db.listRevisions(workspaceId, current.id)).find(
          (revision) => revision.snapshot.status !== MEMORY_ARCHIVED_STATUS,
        );
        next.status = earlier?.snapshot.status ?? MEMORY_DEFAULT_STATUS[current.type];
        if (current.type === 'task') {
          // The project may have dropped that status while the task was archived.
          const project = await this.projectOf(workspaceId, current.id);
          if (!allowedTaskStatuses(project).includes(next.status)) {
            next.status = defaultTaskStatusForProject(project);
          }
        }
      }
    }
    const record = await this.saveRecord(
      actor,
      current,
      next,
      change.kind === 'archive' ? 'set' : 'clear',
      now,
    );
    await this.writeRevision(workspaceId, actor, record, change.kind, reason, now);
    // Pages its body names may have been created while it was archived.
    const unresolved =
      change.kind === 'unarchive' ? await this.syncMentions(workspaceId, actor, record, now) : {};
    return { record, revision: record.revision, ...unresolved };
  }

  // ----------------------------------------------------------------- wikilinks

  /** Where to look up the targets of `links`, loading only what they need. */
  private async wikilinkSource(
    workspaceId: string,
    links: readonly Wikilink[],
  ): Promise<WikilinkSource> {
    const names = links
      .filter(({ target }) => {
        // `#12` and a uuid are never names; `GPT-5` may be a ref or a title.
        const ref = wikilinkRef(target);
        return !ref || ('number' in ref && ref.key !== null);
      })
      .map(({ target }) => memoryNameKey(target));
    const candidates =
      names.length === 0
        ? []
        : this.db.findRecordsByName
          ? await this.db.findRecordsByName(workspaceId, [...new Set(names)])
          : await this.db.listRecords(workspaceId, { includeArchived: true });
    let keys: Promise<ReadonlySet<string>> | undefined;
    return {
      names: new WikilinkNames(candidates),
      byId: async (id) => this.db.getRecord(workspaceId, id),
      byNumber: async (number) => this.db.getRecordByNumber(workspaceId, number),
      projectKeys: () => (keys ??= this.projectKeys(workspaceId, null)),
    };
  }

  /**
   * The record `KEY-n` names, or null. Numbers are unique in a workspace, so
   * any project's key will do (the task may have moved), and so will an earlier
   * key of its project. Any other prefix is a name that looks like a ref
   * (`GPT-5`), not record 5.
   */
  private async recordByKeyRef(
    workspaceId: string,
    source: WikilinkSource,
    ref: { number: number; key: string | null },
  ): Promise<MemoryRecord | null> {
    const record = await source.byNumber(ref.number);
    if (!record || ref.key === null || (await source.projectKeys()).has(ref.key)) return record;
    const projectId = await this.projectIdOf(workspaceId, record.id);
    if (!projectId) return null;
    const hadKey = (await this.db.listRevisions(workspaceId, projectId)).some(
      ({ snapshot }) => (snapshot as { key?: unknown }).key === ref.key,
    );
    return hadKey ? record : null;
  }

  private async resolveWikilink(
    workspaceId: string,
    source: WikilinkSource,
    fromId: string,
    target: string,
  ): Promise<MemoryRecord | MemoryUnresolvedReason> {
    const ref = wikilinkRef(target);
    const found = !ref
      ? null
      : 'id' in ref
        ? await source.byId(ref.id.toLowerCase())
        : await this.recordByKeyRef(workspaceId, source, ref);
    return found ?? source.names.resolve(target, fromId);
  }

  private async resolveWikilinks(
    workspaceId: string,
    source: WikilinkSource,
    fromId: string,
    links: readonly Wikilink[],
  ): Promise<ResolvedWikilinks> {
    const targets = new Map<string, MemoryRecord>();
    const unresolved: MemoryUnresolvedLink[] = [];
    for (const { target, line } of links) {
      const found = await this.resolveWikilink(workspaceId, source, fromId, target);
      if (typeof found === 'string') unresolved.push({ target, reason: found, line });
      // A page that names itself has nothing to link.
      else if (found.id !== fromId) targets.set(found.id, found);
    }
    return { targets, unresolved };
  }

  /**
   * Make the record's `mentions` links match the wikilinks in its body: add the
   * new ones, soft-remove the rest. Other link types are never touched, and no
   * revision is written.
   */
  private async syncMentions(
    workspaceId: string,
    actor: Actor,
    record: MemoryRecord,
    now: Date,
    previousBody = '',
  ): Promise<{ unresolvedLinks?: MemoryUnresolvedLink[] }> {
    const links = distinctWikilinks(parseWikilinks(record.body));
    // Most records have no wikilinks, now or before: nothing to look up.
    if (links.length === 0 && !previousBody.includes('[[')) return {};
    const existing = await this.db.listLinks(workspaceId, {
      fromId: record.id,
      linkType: 'mentions',
    });
    const source = await this.wikilinkSource(workspaceId, links);
    const { targets, unresolved } = await this.resolveWikilinks(
      workspaceId,
      source,
      record.id,
      links,
    );
    for (const link of existing) {
      if (targets.has(link.toId)) targets.delete(link.toId);
      else await this.removeLink(actor, link, WIKILINK_REMOVED_REASON, now);
    }
    for (const toId of targets.keys()) {
      await this.insertLink(
        workspaceId,
        actor,
        { fromId: record.id, toId, linkType: 'mentions' },
        WIKILINK_ADDED_REASON,
        now,
      );
    }
    return unresolved.length > 0 ? { unresolvedLinks: unresolved } : {};
  }

  /** `mentions` links after an update: from its body, and to it when it has a new name. */
  private async updateMentions(
    workspaceId: string,
    actor: Actor,
    before: MemoryRecord,
    after: MemoryRecord,
    now: Date,
  ): Promise<{ unresolvedLinks?: MemoryUnresolvedLink[] }> {
    const unresolved = await this.syncMentions(workspaceId, actor, after, now, before.body);
    const had = new Set(memoryRecordNames(before));
    const added = memoryRecordNames(after).filter((name) => !had.has(name));
    await this.linkMentionsOf(workspaceId, actor, after, added, now);
    return unresolved;
  }

  /**
   * Link the records whose body already names `record` by one of `names`, which
   * it just got. Finds them with the text search, so a name without a searchable
   * word waits for that record's next write.
   */
  private async linkMentionsOf(
    workspaceId: string,
    actor: Actor,
    record: MemoryRecord,
    names: readonly string[],
    now: Date,
  ): Promise<void> {
    const ids = new Set<string>();
    for (const name of names) {
      const phrase = `"${name.replaceAll('"', ' ')}"`;
      for (const id of (await this.db.textSearch(workspaceId, phrase)).keys()) ids.add(id);
    }
    ids.delete(record.id);
    if (ids.size === 0) return;
    const wanted = new Set(names);
    for (const from of (await this.recordsById(workspaceId, [...ids], false)).values()) {
      const links = distinctWikilinks(parseWikilinks(from.body)).filter(({ target }) =>
        wanted.has(memoryNameKey(target)),
      );
      if (links.length === 0) continue;
      const source = await this.wikilinkSource(workspaceId, links);
      const { targets } = await this.resolveWikilinks(workspaceId, source, from.id, links);
      if (!targets.has(record.id)) continue;
      const existing = await this.db.listLinks(workspaceId, {
        fromId: from.id,
        toId: record.id,
        linkType: 'mentions',
      });
      // The whole body again: a title now beats the alias the link went by before.
      if (existing.length === 0) await this.syncMentions(workspaceId, actor, from, now);
    }
  }

  private async parseLinkEnds(
    workspaceId: string,
    change: MemoryLinkChange | MemoryUnlinkChange,
  ): Promise<LinkEnds> {
    if (!isMemoryLinkType(change.linkType)) {
      throw new MemoryError(
        'validation_failed',
        `linkType must be one of: ${MEMORY_MANUAL_LINK_TYPES.join(', ')}.`,
        { field: 'linkType' },
      );
    }
    if (change.linkType === 'mentions') {
      throw new MemoryError(
        'link_rule_violation',
        'mentions links follow the [[wikilinks]] in a record’s body. Change the body instead, or use related_to.',
        { field: 'linkType' },
      );
    }
    let fromId = await this.recordId(workspaceId, change.fromId, 'fromId');
    let toId = await this.recordId(workspaceId, change.toId, 'toId');
    if (fromId === toId) {
      throw new MemoryError('link_rule_violation', 'A record cannot be linked to itself.', {});
    }
    if (change.linkType === 'related_to' && toId < fromId) {
      // Symmetric: stored once with the lower uuid first.
      [fromId, toId] = [toId, fromId];
    }
    return { fromId, toId, linkType: change.linkType };
  }

  private async loadEnds(
    workspaceId: string,
    fromId: string,
    toId: string,
  ): Promise<{ from: MemoryRecord; to: MemoryRecord }> {
    const from = await this.db.getRecord(workspaceId, fromId);
    const to = await this.db.getRecord(workspaceId, toId);
    if (!from || !to) {
      throw new MemoryError('not_found', 'Both linked records must exist in this workspace.', {
        missing: [!from ? 'fromId' : null, !to ? 'toId' : null].filter(Boolean),
      });
    }
    this.assertNotArchived(from);
    this.assertNotArchived(to);
    return { from, to };
  }

  private async removeLink(
    actor: Actor,
    link: MemoryLink,
    reason: string,
    now: Date,
  ): Promise<MemoryLink> {
    const removed: MemoryLink = {
      ...link,
      removedAt: now,
      removedByAgentConnectionId: actor.agentConnectionId,
      removedByName: actor.name,
      removedByUserId: actor.userId,
      removedReason: reason,
    };
    await this.db.updateLink(removed);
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
  private async insertLink(
    workspaceId: string,
    actor: Actor,
    ends: LinkEnds,
    reason: string | null,
    now: Date,
  ): Promise<MemoryLink> {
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
    await this.db.insertLink(link);
    return link;
  }

  /** True when `startId` reaches `targetId` through active links of one type. */
  private async linksReach(
    workspaceId: string,
    linkType: MemoryLinkType,
    startId: string,
    targetId: string,
  ): Promise<boolean> {
    const edges = new Map<string, string[]>();
    for (const link of await this.db.listLinks(workspaceId, { linkType })) {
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

  private async link(
    workspaceId: string,
    actor: Actor,
    ends: LinkEnds,
    reason: string | null,
    replaceParent: boolean,
    status: string | undefined,
    now: Date,
  ): Promise<CommitResult> {
    const { fromId, toId, linkType } = ends;
    const { from, to } = await this.loadEnds(workspaceId, fromId, toId);
    const duplicate = await this.db.listLinks(workspaceId, { fromId, toId, linkType });
    if (duplicate.length > 0) {
      throw new MemoryError('link_rule_violation', 'That link already exists.', {
        linkId: duplicate[0]!.id,
      });
    }

    this.assertStatusArg(status, linkType, to);
    let replacedLink: MemoryLink | undefined;
    if (linkType === 'contains') {
      this.assertCanContain(from, to.type);
      const parent = (await this.db.listLinks(workspaceId, { toId, linkType: 'contains' }))[0];
      if (parent && (await this.inProjectSprint(workspaceId, to))) {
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
        replacedLink = await this.removeLink(
          actor,
          parent,
          reason ?? 'Moved to another project.',
          now,
        );
      }
      await this.settleStatus(
        workspaceId,
        actor,
        to,
        from,
        status,
        reason ?? `Moved to the project ${from.title}.`.slice(0, MEMORY_LIMITS.reasonMax),
        now,
      );
    } else if (linkType === 'depends_on') {
      if (from.type !== 'task' || to.type !== 'task') {
        throw new MemoryError('link_rule_violation', 'depends_on links only join two tasks.', {});
      }
      if (await this.linksReach(workspaceId, linkType, toId, fromId)) {
        throw new MemoryError(
          'cycle_detected',
          `"${to.title}" already depends on "${from.title}" (directly or through other tasks), so this link would create a cycle.`,
          {},
        );
      }
    } else if (linkType === 'references') {
      if (to.type !== 'source') {
        throw new MemoryError(
          'link_rule_violation',
          `references links point to a source; "${to.title}" is a ${to.type}. Use related_to.`,
          {},
        );
      }
    } else if (linkType === 'supersedes') {
      if (from.type !== 'decision' || to.type !== 'decision') {
        throw new MemoryError(
          'link_rule_violation',
          'supersedes links only join two decisions, from the new one to the old one.',
          {},
        );
      }
      if (await this.linksReach(workspaceId, linkType, toId, fromId)) {
        throw new MemoryError(
          'cycle_detected',
          `"${to.title}" already supersedes "${from.title}" (directly or through other decisions), so this link would create a cycle.`,
          {},
        );
      }
    }

    const link = await this.insertLink(
      workspaceId,
      actor,
      ends,
      reason ?? MEMORY_DEFAULT_REASONS.link,
      now,
    );
    return {
      record: from,
      revision: from.revision,
      link,
      ...(replacedLink ? { replacedLink } : {}),
    };
  }

  private async unlink(
    workspaceId: string,
    actor: Actor,
    ends: LinkEnds,
    reason: string,
    status: string | undefined,
    now: Date,
  ): Promise<CommitResult> {
    const { fromId, toId, linkType } = ends;
    const { from, to } = await this.loadEnds(workspaceId, fromId, toId);
    this.assertStatusArg(status, linkType, to);
    if (linkType === 'contains' && (await this.inProjectSprint(workspaceId, to))) {
      throw new MemoryError(
        'sprint_rule_violation',
        `"${to.title}" is in a sprint of this project. Move it to the backlog (sprint_assign with backlog: true) before removing it from the project.`,
        { field: 'to_id' },
      );
    }
    const existing = (await this.db.listLinks(workspaceId, { fromId, toId, linkType }))[0];
    if (!existing) {
      throw new MemoryError('not_found', 'There is no active link like that to remove.', {});
    }
    const link = await this.removeLink(actor, existing, reason, now);
    if (linkType === 'contains') {
      await this.settleStatus(workspaceId, actor, to, null, status, reason, now);
    }
    return { record: from, revision: from.revision, link };
  }

  /** `status` on link and unlink is for a task changing project. */
  private assertStatusArg(
    status: string | undefined,
    linkType: MemoryLinkType,
    child: MemoryRecord,
  ): void {
    if (status === undefined || status === null) return;
    if (linkType !== 'contains' || child.type !== 'task') {
      throw new MemoryError(
        'validation_failed',
        'status is only for contains links to a task: the status it gets in its new place.',
        { field: 'status' },
      );
    }
  }

  /**
   * Make sure a task that joins or leaves a project has a status its new place
   * uses. The caller picks a new one with `status`; the engine never guesses, so
   * without it a status the new place does not use refuses the move. A change
   * is a normal task revision. `project` is null for no project.
   */
  private async settleStatus(
    workspaceId: string,
    actor: Actor,
    task: MemoryRecord,
    project: MemoryRecord | null,
    status: string | undefined,
    reason: string,
    now: Date,
  ): Promise<void> {
    if (task.type !== 'task') return;
    if (status === undefined || status === null) {
      if (allowedTaskStatuses(project).includes(task.status)) return;
      const place = project ? `the project "${project.title}"` : 'a task with no project';
      const choices = resolveProjectStatuses(project).map(({ key }) => key);
      throw new MemoryError(
        'validation_failed',
        `"${task.title}" has the status ${task.status}, which ${place} does not use. Pass status with one of: ${choices.join(', ')}.`,
        { field: 'status', allowed: choices },
      );
    }
    const next = normalizeStatus('task', status, project);
    if (next === task.status) return;
    const record = await this.saveRecord(
      actor,
      task,
      { ...contentOf(task), status: next },
      'keep',
      now,
    );
    await this.writeRevision(workspaceId, actor, record, 'update', reason, now);
  }

  /** True when the task is in a sprint of a project (not a workspace sprint). */
  private async inProjectSprint(workspaceId: string, record: MemoryRecord): Promise<boolean> {
    if (!record.sprintId) return false;
    const sprint = await this.db.getSprint(workspaceId, record.sprintId);
    return Boolean(sprint?.projectId);
  }

  // --------------------------------------------------------------------- reads

  /** The record plus its active links, labelled for the reader. Archived records are returned. */
  async getRecord(workspaceId: string, rawId: string): Promise<MemoryRecordWithLinks> {
    return this.op(async () => {
      const id = await this.recordId(workspaceId, rawId, 'id');
      const record = await this.loadRecord(workspaceId, id);
      const linksOut: MemoryLinkView[] = [];
      const linksIn: MemoryLinkView[] = [];
      const hubIds = await this.urlHubIds(workspaceId);
      let inProject = false;
      for (const link of await this.db.listLinks(workspaceId, { eitherId: id })) {
        if (link.linkType === 'contains' && link.toId === id) inProject = true;
        const otherId = link.fromId === id ? link.toId : link.fromId;
        const other = await this.db.getRecord(workspaceId, otherId);
        if (!other) continue;
        const otherRef = await this.refOf(workspaceId, other);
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
            number: other.number ?? null,
            ref: otherRef,
            ...(this.webBaseUrl
              ? {
                  url: recordUrl(this.webBaseUrl, other.id, { isCompanyHub: hubIds.has(other.id) }),
                }
              : {}),
          },
        });
        if (link.linkType === 'related_to') {
          // Symmetric: shown from both ends and in both directions.
          linksOut.push(view('related'));
          linksIn.push(view('related'));
        } else if (link.fromId === id) {
          linksOut.push(view(MEMORY_LINK_OUT_LABELS[link.linkType]));
        } else {
          linksIn.push(view(MEMORY_LINK_IN_LABELS[link.linkType]));
        }
      }
      const hub = this.db.getHub ? await this.db.getHub(workspaceId, id) : null;
      const files = await this.recordFiles(workspaceId, id);
      return {
        record: await this.present(workspaceId, record, hubIds),
        linksOut,
        linksIn,
        hub,
        space: deriveMemorySpace(record, { isCompanyHub: hub !== null, inProject }),
        ...(files.length > 0 ? { files } : {}),
      };
    });
  }

  // ------------------------------------------------------------ Knowledge Hubs

  /** The backend's hub methods, or a refusal when it has none. */
  private hubStorage(): Required<
    Pick<MemoryBackend, 'getHub' | 'upsertHub' | 'deleteHub' | 'listHubs'>
  > {
    const db = this.db;
    if (!db.getHub || !db.upsertHub || !db.deleteHub || !db.listHubs) {
      throw new MemoryError(
        'validation_failed',
        'This store does not support Knowledge Hubs yet.',
        { field: 'action' },
      );
    }
    return {
      getHub: db.getHub.bind(db),
      upsertHub: db.upsertHub.bind(db),
      deleteHub: db.deleteHub.bind(db),
      listHubs: db.listHubs.bind(db),
    };
  }

  /**
   * The workspace's Knowledge Hubs with their records, by display order then
   * time added. Hubs whose record is archived are left out unless asked for.
   * A backend without hub storage has none.
   */
  async listHubs(
    workspaceId: string,
    options: MemoryHubListOptions = {},
  ): Promise<MemoryHubEntry[]> {
    return this.op(async () => {
      if (options?.includeArchived !== undefined && typeof options.includeArchived !== 'boolean') {
        throw new MemoryError('validation_failed', 'include_archived must be true or false.', {
          field: 'include_archived',
        });
      }
      if (!this.db.listHubs) return [];
      const hubs = [...(await this.db.listHubs(workspaceId))].sort(compareHubs);
      if (hubs.length === 0) return [];
      const records = new Map(
        (
          await this.db.listRecords(workspaceId, {
            ids: hubs.map((hub) => hub.recordId),
            includeArchived: true,
          })
        ).map((record) => [record.id, record]),
      );
      const hubIds = new Set(hubs.map((hub) => hub.recordId));
      const out: MemoryHubEntry[] = [];
      for (const hub of hubs) {
        const record = records.get(hub.recordId);
        if (!record || (record.archivedAt && !options?.includeArchived)) continue;
        out.push({ hub, record: await this.present(workspaceId, record, hubIds) });
      }
      return out;
    });
  }

  /**
   * Add a record as a Knowledge Hub, or change the slug or order of one that
   * already is. Archived records are refused. A new hub goes last unless
   * `displayOrder` says otherwise.
   */
  async addHub(
    workspaceId: string,
    actor: Actor,
    input: MemoryHubAddInput,
  ): Promise<MemoryHubAddResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const id = await this.recordId(workspaceId, input?.id, 'id');
      const slugArg =
        input.slug === undefined || input.slug === null ? input.slug : normalizeHubSlug(input.slug);
      const orderArg =
        input.displayOrder === undefined || input.displayOrder === null
          ? undefined
          : normalizeHubDisplayOrder(input.displayOrder);
      const result = await this.write(workspaceId, async (now) => {
        const storage = this.hubStorage();
        const record = await this.loadRecord(workspaceId, id);
        this.assertNotArchived(record);
        const existing = await storage.getHub(workspaceId, id);
        const others = (await storage.listHubs(workspaceId)).filter((hub) => hub.recordId !== id);
        if (!existing && others.length >= MEMORY_LIMITS.hubsMax) {
          throw new MemoryError(
            'validation_failed',
            `A workspace can have at most ${MEMORY_LIMITS.hubsMax} Knowledge Hubs. Remove one first.`,
            { field: 'id' },
          );
        }
        const slug = slugArg === undefined ? (existing?.slug ?? null) : slugArg;
        if (slug !== null && others.some((hub) => hub.slug === slug)) {
          throw new MemoryError(
            'validation_failed',
            `Another Knowledge Hub already uses the slug "${slug}". Slugs are unique in a workspace.`,
            { field: 'slug' },
          );
        }
        const displayOrder =
          orderArg ??
          existing?.displayOrder ??
          (others.length === 0 ? 0 : Math.max(...others.map((hub) => hub.displayOrder)) + 1);
        const hub: MemoryHub = existing
          ? { ...existing, slug, displayOrder }
          : {
              workspaceId,
              recordId: id,
              slug,
              displayOrder,
              addedAt: now,
              addedByAgentConnectionId: actor.agentConnectionId,
              addedByUserId: actor.userId,
              addedByName: actor.name,
            };
        await storage.upsertHub(hub);
        return { hub, record, created: !existing };
      });
      return { ...result, record: await this.present(workspaceId, result.record) };
    });
  }

  /** Stop a record being a Knowledge Hub. The record itself is untouched. */
  async removeHub(
    workspaceId: string,
    actor: Actor,
    input: MemoryHubRemoveInput,
  ): Promise<MemoryHubRemoveResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const id = await this.recordId(workspaceId, input?.id, 'id');
      const result = await this.write(workspaceId, async () => {
        const storage = this.hubStorage();
        const record = await this.loadRecord(workspaceId, id);
        const hub = await storage.getHub(workspaceId, id);
        if (!hub) {
          throw new MemoryError(
            'validation_failed',
            `The ${record.type} "${record.title}" is not a Knowledge Hub.`,
            { field: 'id' },
          );
        }
        await storage.deleteHub(workspaceId, id);
        return { hub, record, removed: true as const };
      });
      return { ...result, record: await this.present(workspaceId, result.record) };
    });
  }

  /**
   * The Knowledge pages linked to one hub, grouped by type and by topic.
   * Linked records in the project space are only counted. Archived pages, and
   * an archived hub, need `includeArchived`.
   */
  async getHubIndex(
    workspaceId: string,
    rawId: string,
    options: MemoryHubIndexOptions = {},
  ): Promise<MemoryHubIndex> {
    return this.op(async () => {
      if (options?.includeArchived !== undefined && typeof options.includeArchived !== 'boolean') {
        throw new MemoryError('validation_failed', 'include_archived must be true or false.', {
          field: 'include_archived',
        });
      }
      const includeArchived = options?.includeArchived === true;
      const id = await this.recordId(workspaceId, rawId, 'id');
      const record = await this.loadRecord(workspaceId, id);
      const hub = this.db.getHub ? await this.db.getHub(workspaceId, id) : null;
      if (!hub) {
        throw new MemoryError(
          'validation_failed',
          `The ${record.type} "${record.title}" is not a Knowledge Hub, so it has no index.`,
          { field: 'id' },
        );
      }
      if (record.archivedAt && !includeArchived) {
        throw new MemoryError(
          'record_archived',
          `The Knowledge Hub "${record.title}" is archived. Pass include_archived to read its index.`,
          { id: record.id },
        );
      }

      // One read of the workspace's links answers who is linked, who is in a
      // project and every link count.
      const linksOf = new Map<string, MemoryLink[]>();
      const contained = new Set<string>();
      for (const link of await this.db.listLinks(workspaceId, {})) {
        if (link.linkType === 'contains') contained.add(link.toId);
        for (const end of [link.fromId, link.toId]) {
          const list = linksOf.get(end);
          if (list) list.push(link);
          else linksOf.set(end, [link]);
        }
      }
      const others = (recordId: string): string[] =>
        (linksOf.get(recordId) ?? []).map((link) =>
          link.fromId === recordId ? link.toId : link.fromId,
        );
      const hubIds = await this.hubIds(workspaceId);
      const linked = await this.recordsById(workspaceId, others(id), includeArchived);
      const pages = [...linked.values()].filter(
        (page) =>
          deriveMemorySpace(page, {
            isCompanyHub: hubIds.has(page.id),
            inProject: contained.has(page.id),
          }) === 'knowledge',
      );

      let visible: ReadonlySet<string> | null = null;
      if (!includeArchived) {
        const ends = pages.flatMap((page) => others(page.id));
        visible = new Set([
          id,
          ...linked.keys(),
          ...(await this.recordsById(workspaceId, ends, false)).keys(),
        ]);
      }
      const countLinks = (recordId: string): MemoryHubIndexLinkCounts => {
        const counts = { inbound: 0, outbound: 0, total: 0 };
        for (const link of linksOf.get(recordId) ?? []) {
          const out = link.fromId === recordId;
          if (visible && !visible.has(out ? link.toId : link.fromId)) continue;
          const symmetric = link.linkType === 'related_to';
          counts.total += 1;
          if (out || symmetric) counts.outbound += 1;
          if (!out || symmetric) counts.inbound += 1;
        }
        return counts;
      };
      const presented: HubIndexPage[] = [];
      for (const page of pages) {
        presented.push({
          record: await this.present(workspaceId, page, hubIds),
          isCompanyHub: hubIds.has(page.id),
          links: countLinks(page.id),
        });
      }
      return buildHubIndex({
        hub,
        record: await this.present(workspaceId, record, hubIds),
        links: countLinks(id),
        pages: presented,
        otherLinked: linked.size - pages.length,
      });
    });
  }

  // -------------------------------------------------------------------- Files

  /** The backend's File methods, or a refusal when it has none. */
  private fileStorage() {
    const db = this.db;
    if (
      !db.getFile ||
      !db.getFileByHash ||
      !db.insertFile ||
      !db.setFileArchive ||
      !db.findFiles ||
      !db.insertFileCitation ||
      !db.updateFileCitation ||
      !db.listFileCitations
    ) {
      throw new MemoryError('validation_failed', 'This store does not support Files yet.', {
        field: 'action',
      });
    }
    return {
      getFile: db.getFile.bind(db),
      getFileByHash: db.getFileByHash.bind(db),
      getExternalFileByUrl: db.getExternalFileByUrl?.bind(db),
      insertFile: db.insertFile.bind(db),
      setFileArchive: db.setFileArchive.bind(db),
      findFiles: db.findFiles.bind(db),
      insertFileCitation: db.insertFileCitation.bind(db),
      updateFileCitation: db.updateFileCitation.bind(db),
      listFileCitations: db.listFileCitations.bind(db),
    };
  }

  private blobStorage(): BlobStore {
    if (!this.blobs) {
      throw new MemoryError(
        'validation_failed',
        'This store has nowhere to keep the content of Files.',
        { field: 'action' },
      );
    }
    return this.blobs;
  }

  private async loadFile(
    workspaceId: string,
    id: string,
    field = 'file_id',
  ): Promise<WorkspaceFile> {
    const found = await this.fileStorage().getFile(workspaceId, id);
    if (!found) {
      throw new MemoryError('not_found', 'No File with that id in this workspace.', { field, id });
    }
    return found;
  }

  private assertFileNotArchived(file: WorkspaceFile): void {
    if (file.archivedAt) {
      throw new MemoryError(
        'record_archived',
        `The File "${file.title ?? file.filename}" is archived. Unarchive it first.`,
        { id: file.id },
      );
    }
  }

  async addFile(workspaceId: string, actor: Actor, input: FileAddInput): Promise<FileAddResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      this.fileStorage();
      const blobs = this.blobStorage();
      const { bytes, ...details } = normalizeFileInput(input);
      const sha256 = blobSha256(bytes);
      // Before the transaction, so a slow upload holds no lock and no File ever
      // points at bytes that are not there. If the write then fails, the blob
      // stays: another File may have just started to use it.
      await blobs.put({ workspaceId, sha256 }, bytes);
      return this.write(workspaceId, async (now) => {
        const files = this.fileStorage();
        const existing = await files.getFileByHash(workspaceId, sha256);
        if (existing) return { file: existing, created: false };
        const file: WorkspaceFile = {
          ...this.newFile(workspaceId, actor, now),
          ...details,
          storageKind: 'uploaded',
          sizeBytes: bytes.length,
          sha256,
        };
        await files.insertFile(file);
        return { file, created: true };
      });
    });
  }

  /** The parts of a new File that do not come from its input. */
  private newFile(workspaceId: string, actor: Actor, now: Date) {
    return {
      id: this.newId(),
      workspaceId,
      createdAt: now,
      createdByAgentConnectionId: actor.agentConnectionId,
      createdByName: actor.name,
      createdByUserId: actor.userId,
      archivedAt: null,
      archivedByAgentConnectionId: null,
      archivedByName: null,
      archivedByUserId: null,
      archivedReason: null,
    };
  }

  /** Never touches the blob store, so it works on a store that has none. */
  async linkFile(workspaceId: string, actor: Actor, input: FileLinkInput): Promise<FileAddResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      if (!this.fileStorage().getExternalFileByUrl) {
        throw new MemoryError(
          'validation_failed',
          'This store does not support external Files yet.',
          { field: 'action' },
        );
      }
      const details = normalizeFileLink(input);
      return this.write(workspaceId, async (now) => {
        const files = this.fileStorage();
        const file: WorkspaceFile = {
          ...this.newFile(workspaceId, actor, now),
          ...details,
          storageKind: 'external',
          sizeBytes: null,
          sha256: null,
        };
        const url = externalFileUrlKey(file);
        const existing = url === null ? null : await files.getExternalFileByUrl!(workspaceId, url);
        if (existing) return { file: existing, created: false };
        await files.insertFile(file);
        return { file, created: true };
      });
    });
  }

  async getFile(workspaceId: string, id: string): Promise<WorkspaceFile> {
    return this.op(() => this.loadFile(workspaceId, normalizeFileId(id)));
  }

  /** The hash of an uploaded File. An external one has no bytes to look for. */
  private uploadedHash(file: WorkspaceFile): string {
    if (file.sha256 === null) {
      const { message, ...where } = externalFileView(file);
      throw new MemoryError('file_external', message as string, { id: file.id, ...where });
    }
    return file.sha256;
  }

  async getFileContent(workspaceId: string, id: string): Promise<FileContent> {
    return this.op(async () => {
      const file = await this.getFile(workspaceId, id);
      const sha256 = this.uploadedHash(file);
      const bytes = await this.blobStorage().get({ workspaceId, sha256 });
      if (!bytes || blobSha256(bytes) !== sha256) {
        throw new MemoryError(
          'file_content_unavailable',
          bytes
            ? 'The stored content of this File is damaged: it no longer matches its hash. Add the original again to repair it.'
            : 'The content of this File is missing from storage. Add the original again to restore it.',
          { id: file.id, sha256 },
        );
      }
      return { file, bytes };
    });
  }

  /** Null when the blob store does not keep blobs as local files. */
  async getFileLocalPath(workspaceId: string, id: string): Promise<string | null> {
    return this.op(async () => {
      if (!this.blobStorage().localPath) {
        this.uploadedHash(await this.getFile(workspaceId, id));
        return null;
      }
      const { file } = await this.getFileContent(workspaceId, id);
      return this.blobStorage().localPath!({ workspaceId, sha256: file.sha256! });
    });
  }

  async getFileText(
    workspaceId: string,
    id: string,
    options: FileTextOptions = {},
  ): Promise<FileText> {
    return this.op(async () => {
      const file = await this.getFile(workspaceId, id);
      this.uploadedHash(file);
      if (!isTextMimeType(file.mimeType)) {
        throw new MemoryError(
          'validation_failed',
          `This File is ${file.mimeType}, which cannot be read as text.`,
          { field: 'file_id', mimeType: file.mimeType },
        );
      }
      const { bytes } = await this.getFileContent(workspaceId, id);
      return { file, ...readFileText(bytes, options) };
    });
  }

  async listFiles(workspaceId: string, options: FileListOptions = {}): Promise<FileListResult> {
    return this.op(async () => {
      const { find, page } = fileFindFromOptions(options);
      return page(await this.fileStorage().findFiles(workspaceId, find));
    });
  }

  async archiveFile(
    workspaceId: string,
    actor: Actor,
    input: { fileId: string; reason: string },
  ): Promise<WorkspaceFile> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const id = normalizeFileId(input?.fileId);
      const reason = normalizeReason(input?.reason, true)!;
      return this.write(workspaceId, async (now) => {
        const file = await this.loadFile(workspaceId, id);
        this.assertFileNotArchived(file);
        const archive = {
          archivedAt: now,
          archivedByAgentConnectionId: actor.agentConnectionId,
          archivedByName: actor.name,
          archivedByUserId: actor.userId,
          archivedReason: reason,
        };
        await this.fileStorage().setFileArchive(workspaceId, id, archive);
        return { ...file, ...archive };
      });
    });
  }

  async unarchiveFile(
    workspaceId: string,
    actor: Actor,
    input: { fileId: string },
  ): Promise<WorkspaceFile> {
    return this.op(async () => {
      await this.authorize(workspaceId, actor);
      const id = normalizeFileId(input?.fileId);
      return this.write(workspaceId, async () => {
        const file = await this.loadFile(workspaceId, id);
        if (!file.archivedAt) {
          throw new MemoryError(
            'validation_failed',
            `The File "${file.title ?? file.filename}" is not archived.`,
            { field: 'file_id' },
          );
        }
        const archive = {
          archivedAt: null,
          archivedByAgentConnectionId: null,
          archivedByName: null,
          archivedByUserId: null,
          archivedReason: null,
        };
        await this.fileStorage().setFileArchive(workspaceId, id, archive);
        return { ...file, ...archive };
      });
    });
  }

  // ----------------------------------------------------------- file citations

  /** The record's active citation of the File, or null. */
  private async citationOf(
    workspaceId: string,
    recordId: string,
    fileId: string,
  ): Promise<FileCitation | null> {
    const found = await this.fileStorage().listFileCitations(workspaceId, { recordId, fileId });
    return found[0] ?? null;
  }

  private async insertCitation(
    actor: Actor,
    record: MemoryRecord,
    file: WorkspaceFile,
    origin: FileCitationOrigin,
    reason: string | null,
    now: Date,
  ): Promise<FileCitation> {
    const citation: FileCitation = {
      id: this.newId(),
      workspaceId: record.workspaceId,
      recordId: record.id,
      fileId: file.id,
      origin,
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
    await this.fileStorage().insertFileCitation(citation);
    return citation;
  }

  private async removeCitation(
    actor: Actor,
    citation: FileCitation,
    reason: string,
    now: Date,
  ): Promise<FileCitation> {
    const removed: FileCitation = {
      ...citation,
      removedAt: now,
      removedByAgentConnectionId: actor.agentConnectionId,
      removedByName: actor.name,
      removedByUserId: actor.userId,
      removedReason: reason,
    };
    await this.fileStorage().updateFileCitation(removed);
    return removed;
  }

  /**
   * Keep the citation behind a source's `fields.file_id` in step with it, in the
   * same transaction. `previous` is the File it named before this write. A
   * citation someone made by hand is left alone.
   */
  private async syncSourceFile(
    workspaceId: string,
    actor: Actor,
    previous: string | null,
    record: MemoryRecord,
    now: Date,
  ): Promise<void> {
    const next = sourceFileId(record);
    if (next === previous) return;
    if (previous) {
      const old = await this.citationOf(workspaceId, record.id, previous);
      if (old?.origin === 'source_field') {
        await this.removeCitation(actor, old, SOURCE_FILE_CHANGED_REASON, now);
      }
    }
    if (!next) return;
    const file = await this.loadFile(workspaceId, next, 'fields.file_id');
    this.assertFileNotArchived(file);
    if (!(await this.citationOf(workspaceId, record.id, next))) {
      await this.insertCitation(actor, record, file, 'source_field', null, now);
    }
  }

  async citeFile(workspaceId: string, actor: Actor, input: FileCiteInput): Promise<FileCiteResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const recordId = await this.recordId(workspaceId, input?.recordId, 'id');
      const fileId = normalizeFileId(input?.fileId);
      const reason = normalizeReason(input?.reason, false);
      const result = await this.write(workspaceId, async (now) => {
        const record = await this.loadRecord(workspaceId, recordId);
        this.assertNotArchived(record);
        const file = await this.loadFile(workspaceId, fileId);
        this.assertFileNotArchived(file);
        const existing = await this.citationOf(workspaceId, recordId, fileId);
        const citation =
          existing ?? (await this.insertCitation(actor, record, file, 'cited', reason, now));
        return { citation, file, record, created: !existing };
      });
      return { ...result, record: await this.present(workspaceId, result.record) };
    });
  }

  async unciteFile(
    workspaceId: string,
    actor: Actor,
    input: { recordId: string; fileId: string; reason: string },
  ): Promise<FileCitationResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const recordId = await this.recordId(workspaceId, input?.recordId, 'id');
      const fileId = normalizeFileId(input?.fileId);
      const reason = normalizeReason(input?.reason, true)!;
      const result = await this.write(workspaceId, async (now) => {
        const record = await this.loadRecord(workspaceId, recordId);
        this.assertNotArchived(record);
        // An archived File can be let go of: that is how lint is answered.
        const file = await this.loadFile(workspaceId, fileId);
        const existing = await this.citationOf(workspaceId, recordId, fileId);
        if (!existing) {
          throw new MemoryError('not_found', 'This record does not cite that File.', {
            field: 'file_id',
          });
        }
        if (sourceFileId(record) === fileId) {
          throw new MemoryError(
            'validation_failed',
            'This source names the File in fields.file_id. Change or clear that field instead.',
            { field: 'fields.file_id' },
          );
        }
        return { citation: await this.removeCitation(actor, existing, reason, now), file, record };
      });
      return { ...result, record: await this.present(workspaceId, result.record) };
    });
  }

  async listFileCitations(
    workspaceId: string,
    fileId: string,
    options: FileCitationsOptions = {},
  ): Promise<FileCitations> {
    return this.op(async () => {
      const includeArchived = optionalFlag(options.includeArchived, 'include_archived');
      const file = await this.getFile(workspaceId, fileId);
      const all = await this.fileStorage().listFileCitations(workspaceId, { fileId: file.id });
      const records = await this.recordsById(
        workspaceId,
        all.map(({ recordId }) => recordId),
        includeArchived,
      );
      const visible = all.filter(({ recordId }) => records.has(recordId));
      const listed = visible.slice(0, WORKSPACE_FILE_LIMITS.citationsMax);
      const names = await this.graphRecords(
        workspaceId,
        new Set(listed.map(({ recordId }) => records.get(recordId)!)),
        await this.graphContext(workspaceId),
      );
      return {
        file,
        total: visible.length,
        citations: listed.map((citation) => ({ citation, record: names.get(citation.recordId)! })),
        truncated: visible.length > listed.length,
      };
    });
  }

  async listRecordFiles(workspaceId: string, rawId: string): Promise<RecordFile[]> {
    return this.op(async () => {
      this.fileStorage();
      const id = await this.recordId(workspaceId, rawId, 'id');
      await this.loadRecord(workspaceId, id);
      return this.recordFiles(workspaceId, id);
    });
  }

  /** The Files a record cites. None when the backend has no Files. */
  private async recordFiles(workspaceId: string, recordId: string): Promise<RecordFile[]> {
    const citations = (await this.db.listFileCitations?.(workspaceId, { recordId })) ?? [];
    const files = await this.filesById(
      workspaceId,
      citations.map(({ fileId }) => fileId),
    );
    return citations.map((citation) => ({ citation, file: files.get(citation.fileId)! }));
  }

  /** Files by id, archived included, in chunks that stay under a database's bind limit. */
  private async filesById(
    workspaceId: string,
    ids: readonly string[],
  ): Promise<Map<string, WorkspaceFile>> {
    const unique = [...new Set(ids)];
    const out = new Map<string, WorkspaceFile>();
    for (let start = 0; start < unique.length; start += LOCAL_ID_LIST_MAX) {
      for (const file of await this.fileStorage().findFiles(workspaceId, {
        ids: unique.slice(start, start + LOCAL_ID_LIST_MAX),
        includeArchived: true,
      })) {
        out.set(file.id, file);
      }
    }
    return out;
  }

  /** Record id to the archived Files it cites, for lint. */
  private async archivedCitedFiles(workspaceId: string): Promise<Map<string, WorkspaceFile[]>> {
    const citations = (await this.db.listFileCitations?.(workspaceId, {})) ?? [];
    const files = await this.filesById(
      workspaceId,
      citations.map(({ fileId }) => fileId),
    );
    const out = new Map<string, WorkspaceFile[]>();
    for (const { recordId, fileId } of citations) {
      const file = files.get(fileId)!;
      if (file.archivedAt) out.set(recordId, [...(out.get(recordId) ?? []), file]);
    }
    return out;
  }

  // -------------------------------------------------------------- graph reads

  /** Hubs and containment. Pass `links` when every active link is already loaded. */
  private async graphContext(
    workspaceId: string,
    links?: readonly MemoryLink[],
  ): Promise<GraphContext> {
    const contains = links ?? (await this.db.listLinks(workspaceId, { linkType: 'contains' }));
    return {
      hubIds: await this.hubIds(workspaceId),
      parentOf: new Map(
        contains
          .filter((link) => link.linkType === 'contains' && link.removedAt === null)
          .map((link) => [link.toId, link.fromId]),
      ),
    };
  }

  /** Records as graph reads name them. Their projects are loaded together, for the refs. */
  private async graphRecords(
    workspaceId: string,
    records: Iterable<MemoryRecord>,
    { hubIds, parentOf }: GraphContext,
  ): Promise<Map<string, MemoryGraphRecord>> {
    const all = [...records];
    const parentIds = all.flatMap(({ id }) => parentOf.get(id) ?? []);
    const projects = await this.recordsById(workspaceId, parentIds, true);
    return new Map(
      all.map((record) => {
        const isCompanyHub = hubIds.has(record.id);
        const parentId = parentOf.get(record.id);
        const key = parentId === undefined ? null : projects.get(parentId)?.key;
        return [
          record.id,
          {
            id: record.id,
            ref:
              record.number == null ? null : key ? `${key}-${record.number}` : `#${record.number}`,
            type: record.type,
            title: record.title,
            status: record.status,
            archived: record.archivedAt !== null,
            isCompanyHub,
            space: deriveMemorySpace(record, { isCompanyHub, inProject: parentId !== undefined }),
            url: this.webBaseUrl ? recordUrl(this.webBaseUrl, record.id, { isCompanyHub }) : null,
          },
        ];
      }),
    );
  }

  /** The record's incoming links, grouped by type, each `mentions` with the line it is on. */
  async getBacklinks(
    workspaceId: string,
    rawId: string,
    options: MemoryBacklinksOptions = {},
  ): Promise<MemoryBacklinks> {
    return this.op(async () => {
      const includeArchived = optionalFlag(options.includeArchived, 'include_archived');
      const includeRemoved = optionalFlag(options.includeRemoved, 'include_removed');
      const linkTypes = normalizeLinkTypes(options.linkTypes);
      const id = await this.recordId(workspaceId, rawId, 'id');
      const record = await this.loadRecord(workspaceId, id);
      const incoming = (
        await this.db.listLinks(workspaceId, { eitherId: id, activeOnly: !includeRemoved })
      ).filter(
        (link) =>
          (link.toId === id || link.linkType === 'related_to') &&
          (!linkTypes || linkTypes.has(link.linkType)),
      );
      const otherId = (link: MemoryLink) => (link.fromId === id ? link.toId : link.fromId);
      const others = await this.recordsById(workspaceId, incoming.map(otherId), includeArchived);
      const context = await this.graphContext(workspaceId);
      const names = await this.graphRecords(workspaceId, [record, ...others.values()], context);
      const visible = incoming.filter((link) => others.has(otherId(link)));
      let room: number = MEMORY_GRAPH_LIMITS.backlinksMax;
      const groups: MemoryBacklinks['groups'] = [];
      for (const linkType of MEMORY_LINK_TYPES) {
        const ofType = visible.filter((link) => link.linkType === linkType);
        if (ofType.length === 0) continue;
        const listed = ofType.slice(0, room);
        room -= listed.length;
        groups.push({
          linkType,
          label: MEMORY_LINK_IN_LABELS[linkType],
          count: ofType.length,
          links: listed.map((link): MemoryBacklink => {
            const from = others.get(otherId(link))!;
            return {
              linkId: link.id,
              reason: link.reason,
              createdAt: link.createdAt,
              createdByName: link.createdByName,
              removedAt: link.removedAt,
              from: names.get(from.id)!,
              ...(linkType === 'mentions' ? { mention: findMention(from.body, record) } : {}),
            };
          }),
        });
      }
      return {
        record: names.get(id)!,
        total: visible.length,
        groups,
        truncated: visible.length > MEMORY_GRAPH_LIMITS.backlinksMax,
      };
    });
  }

  /** The records within `depth` links of one record, and the links between them. */
  async getGraph(
    workspaceId: string,
    rawId: string,
    options: MemoryGraphOptions = {},
  ): Promise<MemoryGraph> {
    return this.op(async () => {
      const includeArchived = optionalFlag(options.includeArchived, 'include_archived');
      const includeRemoved = optionalFlag(options.includeRemoved, 'include_removed');
      const linkTypes = normalizeLinkTypes(options.linkTypes);
      const types = normalizeRecordTypes(options.types);
      const { depthDefault, depthMax, nodesMax } = MEMORY_GRAPH_LIMITS;
      const depth = normalizeGraphDepth(options.depth, depthDefault, depthMax);
      const limit = clampLimit(options.limit, nodesMax, nodesMax, 'limit');
      const id = await this.recordId(workspaceId, rawId, 'id');
      const start = await this.loadRecord(workspaceId, id);
      const all = await this.db.listLinks(workspaceId, { activeOnly: !includeRemoved });
      const links = linkTypes ? all.filter((link) => linkTypes.has(link.linkType)) : all;
      const { steps, truncated } = await walkGraph({
        start,
        links,
        depth,
        limit,
        accept: (record) => !types || types.has(record.type),
        load: (ids) => this.recordsById(workspaceId, ids, includeArchived),
      });
      const context = await this.graphContext(workspaceId, all);
      const between = graphEdges(links, steps);
      return {
        rootId: id,
        depth,
        nodes: await this.graphNodes(workspaceId, [...steps.values()], context),
        edges: between.edges,
        truncated: truncated || between.truncated,
      };
    });
  }

  private async graphNodes(
    workspaceId: string,
    steps: ReadonlyArray<{ record: MemoryRecord; depth: number }>,
    context: GraphContext,
  ): Promise<MemoryGraphNode[]> {
    const names = await this.graphRecords(
      workspaceId,
      steps.map(({ record }) => record),
      context,
    );
    return steps.map(({ record, depth }) => ({ ...names.get(record.id)!, depth }));
  }

  /** A shortest path between two records, or `found: false` within the depth. */
  async getPath(
    workspaceId: string,
    rawFromId: string,
    rawToId: string,
    options: MemoryPathOptions = {},
  ): Promise<MemoryPath> {
    return this.op(async () => {
      const includeArchived = optionalFlag(options.includeArchived, 'include_archived');
      const linkTypes = normalizeLinkTypes(options.linkTypes);
      const max = MEMORY_GRAPH_LIMITS.pathDepthMax;
      const depth = normalizeGraphDepth(options.depth, max, max);
      const fromId = await this.recordId(workspaceId, rawFromId, 'from_id');
      const toId = await this.recordId(workspaceId, rawToId, 'to_id');
      const start = await this.loadRecord(workspaceId, fromId);
      const end = await this.loadRecord(workspaceId, toId);
      const all = await this.db.listLinks(workspaceId, {});
      const { steps } = await walkGraph({
        start,
        links: linkTypes ? all.filter((link) => linkTypes.has(link.linkType)) : all,
        depth,
        limit: Infinity,
        accept: () => true,
        load: async (ids) => {
          const found = await this.recordsById(workspaceId, ids, includeArchived);
          // The two records asked for count even when they are archived.
          if (ids.includes(toId)) found.set(toId, end);
          return found;
        },
        untilId: toId,
      });
      const path = [];
      for (
        let step = steps.get(toId);
        step;
        step = step.via ? steps.get(step.via.fromId) : undefined
      )
        path.unshift(step);
      return {
        found: path.length > 0,
        length: path.length > 0 ? path.length - 1 : null,
        nodes: await this.graphNodes(workspaceId, path, await this.graphContext(workspaceId, all)),
        edges: path.flatMap(({ via }) => (via ? [graphEdge(via.link)] : [])),
      };
    });
  }

  // --------------------------------------------------------------------- lint

  /** What needs tidying in the workspace, or around one record. Changes nothing. */
  async lint(workspaceId: string, options: MemoryLintOptions = {}): Promise<MemoryLintReport> {
    return this.op(async () => {
      const { staleDaysDefault, staleDaysMax, findingsDefault, findingsMax } = MEMORY_LINT_LIMITS;
      const staleDays = options.staleDays ?? staleDaysDefault;
      if (!Number.isInteger(staleDays) || staleDays < 1 || staleDays > staleDaysMax) {
        throw new MemoryError(
          'validation_failed',
          `stale_days must be a whole number from 1 to ${staleDaysMax}.`,
          { field: 'stale_days' },
        );
      }
      const limit = clampLimit(options.limit, findingsDefault, findingsMax, 'limit');
      const rootId =
        options.id === undefined ? null : await this.recordId(workspaceId, options.id, 'id');
      if (rootId) this.assertNotArchived(await this.loadRecord(workspaceId, rootId));

      const all = await this.db.listRecords(workspaceId, { includeArchived: true });
      const links = await this.db.listLinks(workspaceId, {});
      const byId = new Map(all.map((record) => [record.id, record]));
      const byNumber = new Map(all.map((record) => [record.number, record]));
      const keys = new Set(all.flatMap(({ key }) => key ?? []));
      const source: WikilinkSource = {
        names: new WikilinkNames(all),
        byId: async (id) => byId.get(id) ?? null,
        byNumber: async (number) => byNumber.get(number) ?? null,
        projectKeys: async () => keys,
      };
      const live = all.filter((record) => record.archivedAt === null);
      const context = await this.graphContext(workspaceId, links);
      const views = await this.graphRecords(workspaceId, live, context);
      const archivedFiles = await this.archivedCitedFiles(workspaceId);
      const records: LintRecord[] = [];
      for (const record of live) {
        const { targets, unresolved } = await this.resolveWikilinks(
          workspaceId,
          source,
          record.id,
          distinctWikilinks(parseWikilinks(record.body)),
        );
        records.push({
          record,
          view: views.get(record.id)!,
          mentions: [...targets.keys()],
          unresolved,
          archivedFiles: archivedFiles.get(record.id) ?? [],
        });
      }
      return buildLintReport({
        records,
        links,
        scope: rootId
          ? new Set([
              rootId,
              ...links
                .filter((link) => link.fromId === rootId || link.toId === rootId)
                .map((link) => (link.fromId === rootId ? link.toId : link.fromId)),
            ])
          : null,
        staleDays,
        limit,
        now: this.clock?.() ?? new Date(),
      });
    });
  }

  /** Records by id, in chunks that stay under a database's bind limit. */
  private async recordsById(
    workspaceId: string,
    ids: readonly string[],
    includeArchived: boolean,
  ): Promise<Map<string, MemoryRecord>> {
    const unique = [...new Set(ids)];
    const out = new Map<string, MemoryRecord>();
    for (let start = 0; start < unique.length; start += LOCAL_ID_LIST_MAX) {
      for (const record of await this.db.listRecords(workspaceId, {
        ids: unique.slice(start, start + LOCAL_ID_LIST_MAX),
        includeArchived,
      })) {
        out.set(record.id, record);
      }
    }
    return out;
  }

  /** True for the records of the workspace in `space`. */
  private async spacePredicate(
    workspaceId: string,
    space: MemorySpace,
    hubIds: ReadonlySet<string>,
  ): Promise<(record: MemoryRecord) => boolean> {
    const contained = new Set(
      (await this.db.listLinks(workspaceId, { linkType: 'contains' })).map((link) => link.toId),
    );
    return (record) =>
      deriveMemorySpace(record, {
        isCompanyHub: hubIds.has(record.id),
        inProject: contained.has(record.id),
      }) === space;
  }

  /**
   * `findRecords`, keeping only records `accept` takes. A backend does not know
   * about spaces, so this reads on in sort order until the page is full.
   */
  private async findAccepted(
    workspaceId: string,
    find: RecordFind,
    accept: ((record: MemoryRecord) => boolean) | null,
  ): Promise<MemoryRecord[]> {
    if (!accept) return this.db.findRecords!(workspaceId, find);
    const out: MemoryRecord[] = [];
    const size = Math.max(find.limit, SPACE_SCAN_BATCH);
    let after = find.after;
    for (;;) {
      const batch = await this.db.findRecords!(workspaceId, {
        ...find,
        ...(after ? { after } : {}),
        limit: size,
      });
      for (const record of batch) {
        if (accept(record)) out.push(record);
        if (out.length === find.limit) return out;
      }
      const last = batch[batch.length - 1];
      if (!last || batch.length < size) return out;
      after = recordSortKey(last);
    }
  }

  async search(
    workspaceId: string,
    options: MemorySearchOptions = {},
    actor: Actor | null = null,
  ): Promise<MemorySearchResult> {
    return this.op(async () => {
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

      if (options.type !== undefined && !isMemoryRecordType(options.type)) {
        throw new MemoryError(
          'validation_failed',
          `type must be one of: ${MEMORY_RECORD_TYPES.join(', ')}.`,
          { field: 'type' },
        );
      }
      const filter: RecordFilter = {
        ...(options.type !== undefined ? { type: options.type } : {}),
        includeArchived: options.includeArchived === true,
      };
      if (options.status !== undefined) {
        if (typeof options.status !== 'string' || options.status.length === 0) {
          throw new MemoryError('validation_failed', 'status must be text.', { field: 'status' });
        }
        await this.assertSearchStatus(workspaceId, options.type, options.status);
        filter.status = options.status;
      }
      if (options.priority !== undefined) {
        if (options.priority === MEMORY_NO_PRIORITY) {
          filter.priority = null;
        } else {
          if (!(MEMORY_TASK_PRIORITIES as readonly string[]).includes(options.priority)) {
            throw new MemoryError(
              'validation_failed',
              `priority must be one of: ${MEMORY_TASK_PRIORITIES.join(', ')}, ${MEMORY_NO_PRIORITY}.`,
              { field: 'priority' },
            );
          }
          filter.priority = options.priority;
        }
      }
      if (options.assigneeId !== undefined) {
        if (typeof options.assigneeId !== 'string' || options.assigneeId.trim().length === 0) {
          throw new MemoryError('validation_failed', 'assignee_id must be a member or Agent id.', {
            field: 'assignee_id',
          });
        }
        const raw = options.assigneeId.trim();
        filter.assigneeId = /^[0-9a-f-]{36}$/i.test(raw) ? raw.toLowerCase() : raw;
      }
      if (options.assignedToMe !== undefined && options.assignedToMe !== false) {
        if (options.assignedToMe !== true) {
          throw new MemoryError('validation_failed', 'assigned_to_me must be true or false.', {
            field: 'assigned_to_me',
          });
        }
        Object.assign(filter, this.assignedToFilter(actor));
      }
      if (options.tag !== undefined) {
        const [tag] = normalizeTags([options.tag]);
        filter.tag = tag!;
      }
      if (options.assignee !== undefined) {
        filter.assigneeName = normalizeTaskTextFilter(
          options.assignee,
          'assignee',
          MEMORY_LIMITS.assigneeMax,
        ).toLowerCase();
      }
      if (options.area !== undefined) {
        filter.area = normalizeTaskTextFilter(
          options.area,
          'area',
          MEMORY_LIMITS.areaMax,
        ).toLowerCase();
      }
      if (options.updatedSince !== undefined) {
        filter.updatedSince = new Date(
          normalizeUpdatedSince(options.updatedSince, 'updated_since'),
        );
      }
      const hub = normalizeHubFilter(options.hub);
      const space = normalizeSpaceFilter(options.space);
      let projectId: string | null = null;
      if (options.projectId !== undefined) {
        projectId = await this.recordId(workspaceId, options.projectId, 'projectId');
        filter.parentId = projectId;
      }
      Object.assign(
        filter,
        await this.sprintFilter(workspaceId, projectId, options.sprintId, options.sprint),
      );

      if (options.sort !== undefined && options.sort !== 'priority') {
        throw new MemoryError('validation_failed', 'sort must be priority.', { field: 'sort' });
      }
      const mode: CursorMode = query
        ? 'rank'
        : options.sort === 'priority'
          ? 'priority'
          : projectId
            ? 'order'
            : 'recent';
      const cursor = options.cursor ? decodeCursor(options.cursor, mode) : null;
      const after: SortKey | null = cursor
        ? {
            rank: cursor.r ?? null,
            order: cursor.o ?? null,
            priority: cursor.p ?? 0,
            updated: Date.parse(cursor.u),
            id: cursor.i,
          }
        : null;
      const ranks = mode === 'rank' ? await this.db.textSearch(workspaceId, query) : null;
      if (ranks && looksLikeMemoryRef(query)) {
        // A query that is exactly a ref puts that record first.
        const ref = parseMemoryRecordRef(query, 'query');
        const exact =
          'number' in ref ? await this.db.getRecordByNumber(workspaceId, ref.number) : null;
        if (exact) {
          const top = Math.max(0, ...ranks.values());
          ranks.set(exact.id, top + 1000);
        }
      }
      if (ranks) {
        filter.ids = [...ranks.keys()];
      }
      // Loaded once per search: for the filter, the hub flag and the urls.
      const hubIds = await this.hubIds(workspaceId);
      if (hub === 'only') {
        filter.ids = ranks ? [...hubIds].filter((id) => ranks.has(id)) : [...hubIds];
      } else if (hub === 'exclude' && hubIds.size > 0) {
        filter.excludeIds = [...hubIds];
      }
      const inSpace = space ? await this.spacePredicate(workspaceId, space, hubIds) : null;

      const keyOf = (record: MemoryRecord): SortKey => ({
        rank: ranks ? (ranks.get(record.id) ?? null) : null,
        ...recordSortKey(record),
      });
      let candidates: Array<{ record: MemoryRecord; key: SortKey }>;
      if (mode !== 'rank' && this.db.findRecords) {
        // The backend filters, sorts and pages: no workspace-wide load.
        candidates = (
          await this.findAccepted(
            workspaceId,
            {
              filter,
              sort: mode,
              ...(after ? { after: { ...after, priority: after.priority ?? 0 } } : {}),
              limit: limit + 1,
            },
            inSpace,
          )
        ).map((record) => ({ record, key: keyOf(record) }));
      } else {
        candidates = (await this.findRecordsLocally(workspaceId, filter))
          .filter((record) => !inSpace || inSpace(record))
          .map((record) => ({ record, key: keyOf(record) }))
          .sort((left, right) => compareKeys(mode, left.key, right.key));
        if (after) {
          candidates = candidates.filter((item) => compareKeys(mode, item.key, after) > 0);
        }
      }
      const page = candidates.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor =
        candidates.length > limit && last
          ? encodeCursor({
              m: mode,
              ...(mode === 'rank' ? { r: last.key.rank ?? 0 } : {}),
              ...(mode === 'order' ? { o: last.key.order } : {}),
              ...(mode === 'priority' ? { p: last.key.priority ?? 0 } : {}),
              u: last.record.updatedAt.toISOString(),
              i: last.record.id,
            })
          : null;
      const sprintRefs = new Map<string, MemorySprintRef | null>();
      const sprintRef = async (id: string | null | undefined): Promise<MemorySprintRef | null> => {
        if (!id) return null;
        if (!sprintRefs.has(id)) {
          const found = await this.db.getSprint(workspaceId, id);
          const sprint = found ? await this.presentSprint(workspaceId, found) : null;
          sprintRefs.set(
            id,
            sprint
              ? {
                  id,
                  name: sprint.name,
                  slug: sprint.slug,
                  status: sprint.status,
                  label: sprint.label!,
                  projectId: sprint.projectId ?? null,
                  ...(sprint.url ? { url: sprint.url } : {}),
                }
              : null,
          );
        }
        return sprintRefs.get(id) ?? null;
      };
      const items: MemorySearchHit[] = [];
      for (const { record, key } of page) {
        items.push({
          record: await this.present(workspaceId, record, hubIds),
          rank: mode === 'rank' ? key.rank : null,
          sprint: await sprintRef(record.sprintId),
          isCompanyHub: hubIds.has(record.id),
          ...(space ? { space } : {}),
        });
      }
      return { items, nextCursor };
    });
  }

  /** A search status is built in, or one a project in the workspace defines for its tasks. */
  private async assertSearchStatus(
    workspaceId: string,
    type: MemoryRecordType | undefined,
    status: string,
  ): Promise<void> {
    const allowed = type
      ? [...MEMORY_STATUSES_BY_TYPE[type]]
      : Object.values(MEMORY_STATUSES_BY_TYPE).flat();
    if (status === MEMORY_ARCHIVED_STATUS || allowed.includes(status)) return;
    if (type === undefined || type === 'task') {
      for (const project of await this.customStatusProjects(workspaceId)) {
        allowed.push(...resolveProjectStatuses(project).map(({ key }) => key));
      }
      if (allowed.includes(status)) return;
    }
    throw new MemoryError(
      'validation_failed',
      `status${type ? ` for a ${type}` : ''} must be one of: ${[...new Set(allowed)].join(', ')}.`,
      { field: 'status' },
    );
  }

  /**
   * Tasks assigned to the caller: its Agent connection, else its user, else
   * an Agent or text assignee with the caller's name (local Agents have no id).
   */
  private assignedToFilter(actor: Actor | null): RecordFilter {
    if (!actor) {
      throw new MemoryError(
        'validation_failed',
        'assigned_to_me needs to know who is asking; pass an actor.',
        { field: 'assigned_to_me' },
      );
    }
    if (actor.agentConnectionId) return { assigneeAgentConnectionId: actor.agentConnectionId };
    if (actor.userId) return { assigneeUserId: actor.userId };
    return { unlinkedAssigneeName: actor.name.trim().toLowerCase() };
  }

  /** Records matching `filter`, newest first, at most `limit`: in the backend when it can. */
  private async firstRecords(
    workspaceId: string,
    filter: RecordFilter,
    limit = 1,
  ): Promise<MemoryRecord[]> {
    if (this.db.findRecords) {
      return this.db.findRecords(workspaceId, { filter, sort: 'recent', limit });
    }
    return (await this.findRecordsLocally(workspaceId, filter))
      .sort((left, right) =>
        compareRecordSortKeys('recent', recordSortKey(left), recordSortKey(right)),
      )
      .slice(0, limit);
  }

  /** `findRecords` without the backend's help: load the narrowest set, filter here. */
  private async findRecordsLocally(
    workspaceId: string,
    filter: RecordFilter,
  ): Promise<MemoryRecord[]> {
    if (filter.ids?.length === 0 || filter.sprintIds?.length === 0) return [];
    const records = await this.db.listRecords(workspaceId, {
      ...(filter.type !== undefined ? { type: filter.type } : {}),
      includeArchived: filter.includeArchived === true,
      // A long id list (a text search on a common word) would exceed the
      // database's bind limit; load by type and filter the ids here instead.
      ...(filter.ids !== undefined && filter.ids.length <= LOCAL_ID_LIST_MAX
        ? { ids: filter.ids }
        : {}),
      ...(filter.sprintIds?.length === 1 ? { sprintId: filter.sprintIds[0]! } : {}),
    });
    const children =
      filter.parentId === undefined
        ? null
        : new Set(
            (
              await this.db.listLinks(workspaceId, {
                fromId: filter.parentId,
                linkType: 'contains',
              })
            ).map((link) => link.toId),
          );
    return records.filter(recordFilterPredicate(filter, children));
  }

  async getHistory(
    workspaceId: string,
    rawId: string,
    options: MemoryHistoryOptions = {},
  ): Promise<MemoryRevision[]> {
    return this.op(async () => {
      const id = await this.recordId(workspaceId, rawId, 'id');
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
      await this.loadRecord(workspaceId, id);
      return (await this.db.listRevisions(workspaceId, id))
        .filter((revision) => before === null || revision.revision < before)
        .slice(0, limit);
    });
  }

  /** The active `contains` parent of each id. Ids without a parent are absent. */
  async getParentProjects(
    workspaceId: string,
    ids: readonly string[],
  ): Promise<Map<string, MemoryParentProject>> {
    return this.op(async () => {
      const childIds: string[] = [];
      for (const id of ids) {
        const childId = await this.recordId(workspaceId, id, 'id');
        if (!childIds.includes(childId)) childIds.push(childId);
      }
      const parents = new Map<string, MemoryParentProject>();
      for (const childId of childIds) {
        const link = (
          await this.db.listLinks(workspaceId, { toId: childId, linkType: 'contains' })
        )[0];
        const parent = link ? await this.db.getRecord(workspaceId, link.fromId) : null;
        if (parent) {
          parents.set(childId, { id: parent.id, title: parent.title, key: parent.key ?? null });
        }
      }
      return parents;
    });
  }

  /** Counts by type and status, plus projects with their task counts. Read-only. */
  async getSummary(
    workspaceId: string,
    options: MemorySummaryOptions = {},
  ): Promise<MemorySummary> {
    return this.op(async () => {
      const includeArchived = options.includeArchived === true;
      const hub = normalizeHubFilter(options.hub);
      const space = normalizeSpaceFilter(options.space);
      const { counts, projects: projectRows } = space
        ? await this.summarizeSpace(workspaceId, includeArchived, space, hub)
        : hub === 'only'
          ? await this.summarizeLocally(workspaceId, includeArchived, [
              ...(await this.hubIds(workspaceId)),
            ])
          : await this.summarize(workspaceId, includeArchived, hub === 'exclude');
      const byType = Object.fromEntries(MEMORY_RECORD_TYPES.map((type) => [type, 0])) as Record<
        MemoryRecordType,
        number
      >;
      const byStatus = Object.fromEntries(MEMORY_RECORD_TYPES.map((type) => [type, {}])) as Record<
        MemoryRecordType,
        Record<string, number>
      >;
      let total = 0;
      for (const row of counts) {
        total += row.count;
        byType[row.type] += row.count;
        addStatusCount(byStatus[row.type], row.status, row.count);
      }
      const projects = [...projectRows].sort((left, right) => {
        const a = left.title.toLowerCase();
        const b = right.title.toLowerCase();
        if (a !== b) return a < b ? -1 : 1;
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
      return { total, byType, byStatus, projects };
    });
  }

  /**
   * The whole workspace, optionally without its Knowledge Hubs. Those are few
   * (`MEMORY_LIMITS.hubsMax`), so they are taken off the backend's counts and a
   * backend's `summarizeRecords` does not need to know about them.
   */
  private async summarize(
    workspaceId: string,
    includeArchived: boolean,
    excludeHubs: boolean,
  ): Promise<MemoryRecordSummary> {
    const full = this.db.summarizeRecords
      ? await this.db.summarizeRecords(workspaceId, { includeArchived })
      : await this.summarizeLocally(workspaceId, includeArchived);
    const hubIds = excludeHubs ? await this.hubIds(workspaceId) : new Set<string>();
    if (hubIds.size === 0) return full;
    const counts = full.counts.map((row) => ({ ...row }));
    const projects = full.projects
      .filter((project) => !hubIds.has(project.id))
      .map((project) => ({ ...project }));
    for (const record of await this.db.listRecords(workspaceId, {
      ids: [...hubIds],
      includeArchived,
    })) {
      const row = counts.find((item) => item.type === record.type && item.status === record.status);
      if (row) row.count -= 1;
      if (record.type !== 'task') continue;
      const parentId = await this.projectIdOf(workspaceId, record.id);
      const project = projects.find((item) => item.id === parentId);
      if (project) project.taskCount = Math.max(0, project.taskCount - 1);
    }
    return { counts: counts.filter((row) => row.count > 0), projects };
  }

  /** One space of the workspace, optionally without its Knowledge Hubs or only them. */
  private async summarizeSpace(
    workspaceId: string,
    includeArchived: boolean,
    space: MemorySpace,
    hub: MemoryHubFilter | undefined,
  ): Promise<MemoryRecordSummary> {
    const hubIds = await this.hubIds(workspaceId);
    const inSpace = await this.spacePredicate(workspaceId, space, hubIds);
    return this.summarizeLocally(
      workspaceId,
      includeArchived,
      hub === 'only' ? [...hubIds] : undefined,
      (record) => inSpace(record) && !(hub === 'exclude' && hubIds.has(record.id)),
    );
  }

  /**
   * `summarizeRecords` without the backend's help, for the workspace or only
   * `ids`, and only the records `accept` takes.
   */
  private async summarizeLocally(
    workspaceId: string,
    includeArchived: boolean,
    ids?: readonly string[],
    accept: (record: MemoryRecord) => boolean = () => true,
  ): Promise<MemoryRecordSummary> {
    if (ids?.length === 0) return { counts: [], projects: [] };
    const records = (
      await this.db.listRecords(workspaceId, {
        includeArchived,
        ...(ids ? { ids } : {}),
      })
    ).filter(accept);
    const counts = new Map<string, MemoryRecordSummary['counts'][number]>();
    for (const record of records) {
      const key = `${record.type}\u0000${record.status}`;
      const row = counts.get(key);
      if (row) row.count += 1;
      else counts.set(key, { type: record.type, status: record.status, count: 1 });
    }
    const tasks = new Set(
      records.filter((record) => record.type === 'task').map((record) => record.id),
    );
    const projects: MemoryRecordSummary['projects'] = [];
    for (const project of records.filter((record) => record.type === 'project')) {
      const children = await this.db.listLinks(workspaceId, {
        fromId: project.id,
        linkType: 'contains',
      });
      projects.push({
        id: project.id,
        title: project.title,
        status: project.status,
        archived: project.archivedAt !== null,
        taskCount: children.filter((link) => tasks.has(link.toId)).length,
      });
    }
    return { counts: [...counts.values()], projects };
  }

  // ------------------------------------------------------------------- sprints

  private async loadSprint(workspaceId: string, id: string): Promise<MemorySprint> {
    const found = await this.db.getSprint(workspaceId, id);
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
    if (sprint.projectId === null) {
      // A workspace sprint takes tasks from any project, or from none.
      return;
    }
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
        `The sprint "${sprint.name}" belongs to another project. A task can be in a sprint of its own project or in a workspace sprint.`,
        { field: 'sprint_id' },
      );
    }
  }

  private async projectIdOf(workspaceId: string, id: string): Promise<string | null> {
    return (
      (await this.db.listLinks(workspaceId, { toId: id, linkType: 'contains' }))[0]?.fromId ?? null
    );
  }

  /** The project a record is in, or null. */
  private async projectOf(workspaceId: string, id: string): Promise<MemoryRecord | null> {
    const projectId = await this.projectIdOf(workspaceId, id);
    return projectId ? await this.db.getRecord(workspaceId, projectId) : null;
  }

  /** Projects that define their own task statuses, oldest first. Archived ones count too. */
  private async customStatusProjects(workspaceId: string): Promise<MemoryRecord[]> {
    return (await this.db.listRecords(workspaceId, { type: 'project', includeArchived: true }))
      .filter(hasCustomStatuses)
      .sort(
        (left, right) =>
          left.createdAt.getTime() - right.createdAt.getTime() || (left.id < right.id ? -1 : 1),
      );
  }

  /**
   * The project of every task in a project with its own statuses. A task that is
   * not here uses the defaults. One query, plus one per such project, so a
   * workspace without custom statuses pays for one read.
   */
  private async customStatusIndex(workspaceId: string): Promise<CustomStatusProjects> {
    const index = new Map<string, MemoryRecord>();
    for (const project of await this.customStatusProjects(workspaceId)) {
      for (const link of await this.db.listLinks(workspaceId, {
        fromId: project.id,
        linkType: 'contains',
      })) {
        index.set(link.toId, project);
      }
    }
    return index;
  }

  /**
   * The columns for a sprint's tasks: the statuses of `projectId` when the board
   * is one project's, else the defaults and those of every project with a task
   * in it. A task status no column covers gets its own, before `archived`, so no
   * task is left out.
   */
  private async statusColumns(
    workspaceId: string,
    projectId: string | null,
    tasks: readonly MemoryRecord[],
    custom: CustomStatusProjects,
  ): Promise<MemoryStatusColumn[]> {
    let columns: MemoryStatusColumn[];
    if (projectId) {
      columns = projectStatusColumns(await this.db.getRecord(workspaceId, projectId));
    } else {
      const involved = new Set<MemoryRecord>();
      for (const task of tasks) {
        const project = custom.get(task.id);
        if (project) involved.add(project);
      }
      // The index is built oldest project first; keep that order, not the tasks'.
      columns = mergeStatusColumns([...new Set(custom.values())].filter((p) => involved.has(p)));
    }
    for (const { status } of tasks) {
      if (!columns.some((column) => column.status === status)) {
        columns.splice(-1, 0, { status, label: status });
      }
    }
    return columns;
  }

  /** Moves one task to a sprint (or the backlog) with a revision. */
  private async moveTask(
    workspaceId: string,
    actor: Actor,
    task: MemoryRecord,
    sprintId: string | null,
    reason: string,
    now: Date,
  ): Promise<MemoryRecord> {
    const record = await this.saveRecord(actor, task, contentOf(task), 'keep', now, {
      id: sprintId,
    });
    await this.writeRevision(workspaceId, actor, record, 'update', reason, now);
    return record;
  }

  /** Task update that also moves the task to a sprint or the backlog (one revision). */
  private async updateWithSprint(
    workspaceId: string,
    actor: Actor,
    id: string,
    expected: number,
    reason: string,
    patch: MemoryUpdatePatch | null,
    targetSprintId: string | null,
    now: Date,
  ): Promise<CommitResult> {
    const current = await this.loadRecord(workspaceId, id);
    this.assertRevision(current, expected);
    this.assertNotArchived(current);
    if (current.type !== 'task') {
      throw new MemoryError(
        'sprint_rule_violation',
        `Only tasks can be in a sprint; "${current.title}" is a ${current.type}.`,
        { field: 'sprint_id' },
      );
    }
    const from = current.sprintId ? await this.db.getSprint(workspaceId, current.sprintId) : null;
    if (from && from.id !== targetSprintId && from.status === 'completed') {
      throw new MemoryError(
        'sprint_completed',
        `"${current.title}" is in the completed sprint "${from.name}", which is read-only.`,
        { sprintId: from.id },
      );
    }
    if (targetSprintId && targetSprintId !== current.sprintId) {
      this.assertSprintTakesTasks(
        await this.loadSprint(workspaceId, targetSprintId),
        await this.projectIdOf(workspaceId, current.id),
      );
    }
    const { next, extras } = patch
      ? await this.patched(workspaceId, current, patch)
      : { next: contentOf(current), extras: {} };
    const record = await this.saveRecord(
      actor,
      current,
      next,
      'keep',
      now,
      { id: targetSprintId },
      extras,
    );
    await this.writeRevision(workspaceId, actor, record, 'update', reason, now);
    const unresolved = await this.updateMentions(workspaceId, actor, current, record, now);
    return { record, revision: record.revision, ...unresolved };
  }

  private async nextPosition(workspaceId: string, projectId: string | null): Promise<number> {
    const all = await this.db.listSprints(workspaceId, { projectId, includeArchived: true });
    return all.reduce((max, sprint) => Math.max(max, sprint.position), -1) + 1;
  }

  private async assertSlugFree(
    workspaceId: string,
    projectId: string | null,
    slug: string,
    exceptId: string | null,
  ): Promise<void> {
    const clash = (await this.db.listSprints(workspaceId, { projectId })).find(
      (sprint) => sprint.slug === slug && sprint.id !== exceptId,
    );
    if (clash) {
      throw new MemoryError(
        'validation_failed',
        `The sprint "${clash.name}" ${projectId ? 'in this project' : 'among workspace sprints'} already uses the slug "${slug}". Pick another name or pass a slug.`,
        { field: 'slug' },
      );
    }
  }

  private async insertSprint(
    workspaceId: string,
    actor: Actor,
    values: {
      projectId: string | null;
      name: string;
      slug: string;
      goal: string | null;
      startsOn: string | null;
      endsOn: string | null;
      position: number;
    },
    now: Date,
  ): Promise<MemorySprint> {
    await this.assertSlugFree(workspaceId, values.projectId, values.slug, null);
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
      mergedIntoSprintId: null,
    };
    await this.db.insertSprint(sprint);
    return sprint;
  }

  /** The one sprint save: bumps revision and provenance. */
  private async saveSprint(
    actor: Actor,
    sprint: MemorySprint,
    set: Partial<MemorySprint>,
    now: Date,
  ): Promise<MemorySprint> {
    const next: MemorySprint = {
      ...sprint,
      ...set,
      revision: sprint.revision + 1,
      updatedAt: now,
      updatedByAgentConnectionId: actor.agentConnectionId,
      updatedByUserId: actor.userId,
      updatedByName: actor.name,
    };
    await this.db.updateSprint(next);
    return next;
  }

  async createSprint(
    workspaceId: string,
    actor: Actor,
    input: MemorySprintCreateInput,
  ): Promise<MemorySprint> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const projectId =
        input?.projectId === undefined || input?.projectId === null
          ? null
          : await this.recordId(workspaceId, input.projectId, 'project_id');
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
      const created = await this.write(workspaceId, async (now) => {
        if (projectId) {
          const project = await this.loadRecord(workspaceId, projectId);
          if (project.type !== 'project') {
            throw new MemoryError(
              'sprint_rule_violation',
              `Sprints belong to a project or the workspace; "${project.title}" is a ${project.type}.`,
              { field: 'project_id' },
            );
          }
          this.assertNotArchived(project);
        }
        return await this.insertSprint(
          workspaceId,
          actor,
          {
            projectId,
            name,
            slug,
            goal,
            startsOn,
            endsOn,
            position: position ?? (await this.nextPosition(workspaceId, projectId)),
          },
          now,
        );
      });
      return await this.presentSprint(workspaceId, created);
    });
  }

  async updateSprint(
    workspaceId: string,
    actor: Actor,
    sprintId: string,
    expectedRevision: number,
    reason: string,
    patch: MemorySprintPatch,
  ): Promise<MemorySprint> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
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
      const updated = await this.write(workspaceId, async (now) => {
        const sprint = await this.loadSprint(workspaceId, id);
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
          await this.assertSlugFree(workspaceId, sprint.projectId ?? null, slug, sprint.id);
        }
        const set: Partial<MemorySprint> = {};
        if (name !== undefined) set.name = name;
        if (slug !== undefined) set.slug = slug;
        if (goal !== undefined) set.goal = goal;
        if (startsOn !== undefined) set.startsOn = startsOn;
        if (endsOn !== undefined) set.endsOn = endsOn;
        if (position !== undefined) set.position = position;
        return await this.saveSprint(actor, sprint, set, now);
      });
      return await this.presentSprint(workspaceId, updated);
    });
  }

  private async activeSprintOf(
    workspaceId: string,
    projectId: string | null,
    exceptId: string,
  ): Promise<MemorySprint | null> {
    return (
      (await this.db.listSprints(workspaceId, { projectId })).find(
        (sprint) => sprint.status === 'active' && sprint.id !== exceptId,
      ) ?? null
    );
  }

  private async startLoaded(
    workspaceId: string,
    actor: Actor,
    sprint: MemorySprint,
    now: Date,
  ): Promise<MemorySprint> {
    this.assertSprintOpen(sprint);
    if (sprint.status !== 'planned') {
      throw new MemoryError(
        'sprint_rule_violation',
        `The sprint "${sprint.name}" is already ${sprint.status}.`,
        { sprintId: sprint.id },
      );
    }
    const active = await this.activeSprintOf(workspaceId, sprint.projectId ?? null, sprint.id);
    if (active) {
      throw new MemoryError(
        'sprint_active_conflict',
        `The sprint "${active.name}" is already active ${sprint.projectId ? 'in this project' : 'among workspace sprints'}. Complete it before starting "${sprint.name}".`,
        { activeSprintId: active.id, activeSprintName: active.name },
      );
    }
    return await this.saveSprint(actor, sprint, { status: 'active', startedAt: now }, now);
  }

  async startSprint(
    workspaceId: string,
    actor: Actor,
    sprintId: string,
    reason?: string | null,
  ): Promise<MemorySprint> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const id = normalizeMemoryId(sprintId, 'sprint_id');
      normalizeReason(reason, false);
      return await this.presentSprint(
        workspaceId,
        await this.write(workspaceId, async (now) =>
          this.startLoaded(workspaceId, actor, await this.loadSprint(workspaceId, id), now),
        ),
      );
    });
  }

  async assignSprint(
    workspaceId: string,
    actor: Actor,
    input: { taskIds: string[]; sprintId?: string | null; backlog?: boolean; reason?: string },
  ): Promise<MemorySprintAssignResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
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
      const taskIds = await this.recordIds(workspaceId, input.taskIds, 'task_ids');
      const hasSprint = input.sprintId !== undefined && input.sprintId !== null;
      if (hasSprint === (input.backlog === true)) {
        throw new MemoryError(
          'validation_failed',
          'Pass either sprint_id (move into that sprint) or backlog: true (move to the backlog).',
          { field: 'sprint_id' },
        );
      }
      const targetId = hasSprint ? normalizeMemoryId(input.sprintId, 'sprint_id') : null;
      const reason = normalizeReason(input.reason, false) ?? MEMORY_DEFAULT_REASONS.sprint_assign;
      const result = await this.write(
        workspaceId,
        async (now): Promise<MemorySprintAssignResult> => {
          const target = targetId ? await this.loadSprint(workspaceId, targetId) : null;
          if (target) this.assertSprintOpen(target);
          const tasks = new Map<string, MemoryRecord>();
          for (const id of taskIds) {
            const found = await this.db.getRecord(workspaceId, id);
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
            const from = task.sprintId ? await this.db.getSprint(workspaceId, task.sprintId) : null;
            if (from && from.status === 'completed') {
              throw new MemoryError(
                'sprint_completed',
                `"${task.title}" is in the completed sprint "${from.name}", which is read-only.`,
                { id, sprintId: from.id },
              );
            }
            if (target)
              this.assertSprintTakesTasks(target, await this.projectIdOf(workspaceId, id));
            moved.push(await this.moveTask(workspaceId, actor, task, targetId, reason, now));
          }
          return { sprint: target, moved, unchangedIds };
        },
      );
      return {
        ...result,
        sprint: result.sprint ? await this.presentSprint(workspaceId, result.sprint) : null,
        moved: await this.presentAll(workspaceId, result.moved),
      };
    });
  }

  private async sprintTasks(workspaceId: string, sprintId: string): Promise<MemoryRecord[]> {
    return (
      await this.db.listRecords(workspaceId, { sprintId, type: 'task', includeArchived: true })
    )
      .map((record) => ({
        record,
        key: {
          rank: null,
          order: recordSortOrder(record),
          updated: record.updatedAt.getTime(),
          id: record.id,
        },
      }))
      .sort((left, right) => compareKeys('order', left.key, right.key))
      .map(({ record }) => record);
  }

  private async plannedSprintsOf(
    workspaceId: string,
    projectId: string | null,
  ): Promise<MemorySprint[]> {
    return (await this.db.listSprints(workspaceId, { projectId })).filter(
      (sprint) => sprint.status === 'planned',
    );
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

  private withCounts(
    sprint: MemorySprint,
    tasks: MemoryRecord[],
    custom: CustomStatusProjects,
  ): MemorySprintWithCounts {
    return {
      ...sprint,
      counts: sprintCounts(
        tasks.map(({ id, status }) => ({
          status,
          count: 1,
          category: getStatusCategory(status, custom.get(id)),
        })),
      ),
    };
  }

  private preview(
    sprint: MemorySprint,
    tasks: MemoryRecord[],
    planned: MemorySprint[],
    custom: CustomStatusProjects,
  ): MemorySprintCompletionPreview {
    return {
      sprint: this.withCounts(sprint, tasks, custom),
      unfinishedTasks: tasks.filter(
        (task) => !isFinishedTaskStatus(task.status, custom.get(task.id)),
      ),
      candidateNextSprints: planned.filter((s) => s.id !== sprint.id),
      defaultNextSprintId: this.defaultNext(sprint, planned)?.id ?? null,
    };
  }

  /** Read-only completion preview. Never writes. */
  async previewSprintCompletion(
    workspaceId: string,
    sprintId: string,
  ): Promise<MemorySprintCompletionPreview> {
    return this.op(async () => {
      const id = normalizeMemoryId(sprintId, 'sprint_id');
      const sprint = await this.loadSprint(workspaceId, id);
      return await this.presentPreview(
        workspaceId,
        this.preview(
          sprint,
          await this.sprintTasks(workspaceId, id),
          await this.plannedSprintsOf(workspaceId, sprint.projectId ?? null),
          await this.customStatusIndex(workspaceId),
        ),
      );
    });
  }

  private async presentPreview(
    workspaceId: string,
    preview: MemorySprintCompletionPreview,
  ): Promise<MemorySprintCompletionPreview> {
    return {
      ...preview,
      sprint: await this.presentSprint(workspaceId, preview.sprint),
      unfinishedTasks: await this.presentAll(workspaceId, preview.unfinishedTasks),
      candidateNextSprints: await this.presentSprints(workspaceId, preview.candidateNextSprints),
    };
  }

  async completeSprint(
    workspaceId: string,
    actor: Actor,
    input: MemorySprintCompleteInput,
  ): Promise<MemorySprintCompleteResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const id = normalizeMemoryId(input?.sprintId, 'sprint_id');
      const unfinishedTo = input.unfinishedTo;
      if (
        unfinishedTo !== undefined &&
        unfinishedTo !== 'backlog' &&
        unfinishedTo !== 'next_sprint'
      ) {
        throw new MemoryError(
          'validation_failed',
          'unfinished_to must be backlog or next_sprint.',
          {
            field: 'unfinished_to',
          },
        );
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
      const result = await this.write(
        workspaceId,
        async (now): Promise<MemorySprintCompleteResult> => {
          const sprint = await this.loadSprint(workspaceId, id);
          this.assertSprintOpen(sprint);
          if (sprint.status !== 'active') {
            throw new MemoryError(
              'sprint_rule_violation',
              `The sprint "${sprint.name}" is planned. Start it before completing it.`,
              { sprintId: sprint.id },
            );
          }
          const tasks = await this.sprintTasks(workspaceId, id);
          const planned = await this.plannedSprintsOf(workspaceId, sprint.projectId ?? null);
          const custom = await this.customStatusIndex(workspaceId);
          const unfinished = tasks.filter(
            (task) => !isFinishedTaskStatus(task.status, custom.get(task.id)),
          );
          if (input.dryRun === true || (unfinished.length > 0 && unfinishedTo === undefined)) {
            return { completed: false, preview: this.preview(sprint, tasks, planned, custom) };
          }

          // The next sprint: the one moved tasks go to and/or the one start_next starts.
          const needsNext = unfinishedTo === 'next_sprint' || startNext;
          let next: MemorySprint | null = null;
          if (needsNext) {
            if (nextId) {
              next = await this.db.getSprint(workspaceId, nextId);
              if (!next) {
                throw new MemoryError('not_found', 'No sprint with that id in this workspace.', {
                  id: nextId,
                });
              }
              if (
                (next.projectId ?? null) !== (sprint.projectId ?? null) ||
                next.id === sprint.id
              ) {
                throw new MemoryError(
                  'sprint_rule_violation',
                  'next_sprint_id must be another sprint of the same project (or, for a workspace sprint, another workspace sprint).',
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
                next = await this.insertSprint(
                  workspaceId,
                  actor,
                  {
                    projectId: sprint.projectId ?? null,
                    name: nextName,
                    slug: sprintSlugFromName(nextName),
                    goal: null,
                    startsOn: null,
                    endsOn: null,
                    position: await this.nextPosition(workspaceId, sprint.projectId ?? null),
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
            await this.moveTask(workspaceId, actor, task, moveTo, reasonText, now);
            movedTaskIds.push(task.id);
          }
          const { counts } = this.withCounts(sprint, tasks, custom);
          const stats: MemorySprintCompletionStats = {
            total: counts.total,
            done: counts.done,
            unfinished: counts.unfinished,
            moved_to: { sprint_id: moveTo, count: movedTaskIds.length },
            by_status: counts.byStatus,
            started_at: sprint.startedAt ? sprint.startedAt.toISOString() : null,
            completed_at: now.toISOString(),
          };
          const completed = await this.saveSprint(
            actor,
            sprint,
            { status: 'completed', completedAt: now, completionStats: stats },
            now,
          );
          if (startNext && next) {
            next = await this.startLoaded(workspaceId, actor, next, now);
          }
          return {
            completed: true,
            sprint: completed,
            stats,
            nextSprint: needsNext ? next : null,
            movedTaskIds,
          };
        },
      );
      if (!result.completed) {
        return {
          completed: false,
          preview: await this.presentPreview(workspaceId, result.preview),
        };
      }
      return {
        ...result,
        sprint: await this.presentSprint(workspaceId, result.sprint),
        nextSprint: result.nextSprint
          ? await this.presentSprint(workspaceId, result.nextSprint)
          : null,
      };
    });
  }

  async archiveSprint(
    workspaceId: string,
    actor: Actor,
    sprintId: string,
    reason: string,
  ): Promise<MemorySprintArchiveResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const id = normalizeMemoryId(sprintId, 'sprint_id');
      const why = normalizeReason(reason, true)!;
      const result = await this.write(workspaceId, async (now) => {
        const sprint = await this.loadSprint(workspaceId, id);
        this.assertSprintOpen(sprint);
        if (sprint.status !== 'planned') {
          throw new MemoryError(
            'sprint_rule_violation',
            `Only planned sprints can be archived; "${sprint.name}" is ${sprint.status}.`,
            { sprintId: sprint.id },
          );
        }
        const movedTaskIds: string[] = [];
        for (const task of await this.db.listRecords(workspaceId, {
          sprintId: id,
          includeArchived: true,
        })) {
          await this.moveTask(
            workspaceId,
            actor,
            task,
            null,
            sprintArchivedReason(sprint.name, why),
            now,
          );
          movedTaskIds.push(task.id);
        }
        const archived = await this.saveSprint(actor, sprint, { archivedAt: now }, now);
        return { sprint: archived, movedTaskIds };
      });
      return { ...result, sprint: await this.presentSprint(workspaceId, result.sprint) };
    });
  }

  private async countsFor(
    workspaceId: string,
    sprintId: string,
    custom: CustomStatusProjects,
  ): Promise<MemorySprintWithCounts['counts']> {
    return this.withCounts(
      {} as MemorySprint,
      await this.sprintTasks(workspaceId, sprintId),
      custom,
    ).counts;
  }

  /**
   * Sprints in position order, with live task counts and labels. With a
   * project: that project's sprints. Without: workspace sprints, or every sprint
   * with `scope: 'all'`. `status` filters by status or label alias.
   */
  async listSprints(
    workspaceId: string,
    projectId: string | null | undefined,
    options: {
      includeArchived?: boolean;
      scope?: MemorySprintListScope;
      status?: string;
    } = {},
  ): Promise<MemorySprintWithCounts[]> {
    return this.op(async () => {
      if (options.scope !== undefined && options.scope !== 'workspace' && options.scope !== 'all') {
        throw new MemoryError('validation_failed', 'scope must be workspace or all.', {
          field: 'scope',
        });
      }
      let filter = null;
      if (options.status !== undefined) {
        filter =
          typeof options.status === 'string' ? parseSprintStatusFilter(options.status) : null;
        if (!filter) {
          throw new MemoryError(
            'validation_failed',
            'status must be planned, active, completed, or the labels current, next, future or done.',
            { field: 'status' },
          );
        }
      }
      let query: { projectId?: string | null } = { projectId: null };
      if (projectId !== undefined && projectId !== null) {
        const project = await this.loadRecord(
          workspaceId,
          await this.recordId(workspaceId, projectId, 'project_id'),
        );
        if (project.type !== 'project') {
          throw new MemoryError(
            'validation_failed',
            `project_id must be a project; that record is a ${project.type}.`,
            { field: 'project_id' },
          );
        }
        query = { projectId: project.id };
      } else if (options.scope === 'all') {
        query = {};
      }
      let sprints = await this.db.listSprints(workspaceId, {
        ...query,
        includeArchived: options.includeArchived === true,
      });
      if (filter) {
        // Drop what the filter cannot match before counting tasks per sprint.
        // next and future are labels of planned sprints.
        const wanted =
          filter === 'active' || filter === 'current'
            ? 'active'
            : filter === 'completed' || filter === 'done'
              ? 'completed'
              : 'planned';
        sprints = sprints.filter((sprint) => sprint.status === wanted);
      }
      if (query.projectId === undefined) {
        // Every sprint: workspace sprints first, then each project's, each by position.
        sprints = [...sprints].sort((left, right) => {
          const a = left.projectId ?? '';
          const b = right.projectId ?? '';
          if (a !== b) return a < b ? -1 : 1;
          return compareSprints(left, right);
        });
      }
      const custom: CustomStatusProjects =
        sprints.length > 0 ? await this.customStatusIndex(workspaceId) : new Map();
      const withCounts: MemorySprintWithCounts[] = [];
      for (const sprint of sprints) {
        withCounts.push(
          await this.presentSprint(workspaceId, {
            ...sprint,
            counts: await this.countsFor(workspaceId, sprint.id, custom),
          }),
        );
      }
      return withCounts.filter(
        (sprint) => !filter || sprintMatchesStatusFilter(sprint.status, sprint.label!, filter),
      );
    });
  }

  /**
   * One sprint by id, or by slug: a project's sprint with projectId, else a
   * workspace sprint. The slug may also be active, current or next.
   */
  private async findSprint(
    workspaceId: string,
    projectId: string | null,
    value: string,
    field: string,
  ): Promise<MemorySprint> {
    const text = value.trim().toLowerCase();
    const scopes: Array<string | null> = projectId ? [projectId, null] : [null];
    const pick = async (scope: string | null): Promise<MemorySprint | null> => {
      const sprints = await this.db.listSprints(workspaceId, { projectId: scope });
      if (text === 'active' || text === 'current') {
        return sprints.find((sprint) => sprint.status === 'active') ?? null;
      }
      if (text === 'next') {
        return sprints.find((sprint) => sprint.status === 'planned') ?? null;
      }
      const slug = normalizeSprintSlug(text);
      return sprints.find((sprint) => sprint.slug === slug) ?? null;
    };
    for (const scope of scopes) {
      const found = await pick(scope);
      if (found) return found;
    }
    throw new MemoryError(
      'not_found',
      text === 'active' || text === 'current' || text === 'next'
        ? `There is no ${text} sprint ${projectId ? 'in that project or the workspace' : 'among workspace sprints'}.`
        : `No sprint with slug "${text}" ${projectId ? 'in that project or among workspace sprints' : 'among workspace sprints'}.`,
      { field },
    );
  }

  /** One sprint with its tasks, by id or by slug (slug ignores archived sprints). */
  async getSprint(
    workspaceId: string,
    ref: { sprintId: string } | { projectId?: string | null; slug: string },
  ): Promise<MemorySprintDetail> {
    return this.op(async () => {
      let sprint: MemorySprint;
      if ('sprintId' in ref && ref.sprintId !== undefined) {
        sprint = await this.loadSprint(workspaceId, normalizeMemoryId(ref.sprintId, 'sprint_id'));
      } else {
        const { projectId, slug } = ref as { projectId?: string | null; slug: string };
        const project =
          projectId === undefined || projectId === null
            ? null
            : await this.recordId(workspaceId, projectId, 'project_id');
        const wanted = normalizeSprintSlug(slug);
        const found = (await this.db.listSprints(workspaceId, { projectId: project })).find(
          (item) => item.slug === wanted,
        );
        if (!found) {
          throw new MemoryError(
            'not_found',
            `No sprint with slug "${wanted}" ${project ? 'in that project' : 'among workspace sprints'}.`,
            { slug: wanted },
          );
        }
        sprint = found;
      }
      const max = MEMORY_SPRINT_LIMITS.sprintTasksMax;
      const tasks = await this.sprintTasks(workspaceId, sprint.id);
      const custom = await this.customStatusIndex(workspaceId);
      return {
        sprint: await this.presentSprint(workspaceId, this.withCounts(sprint, tasks, custom)),
        statuses: await this.statusColumns(workspaceId, sprint.projectId ?? null, tasks, custom),
        tasks: await this.presentAll(workspaceId, tasks.slice(0, max)),
        tasksTruncated: tasks.length > max,
      };
    });
  }

  /**
   * A sprint board: its tasks grouped by status, each with its project. Works
   * for project and workspace sprints; projectId filters the tasks. Columns
   * follow the statuses of the project the board is for (see `statusColumns`).
   */
  async board(workspaceId: string, input: MemoryBoardInput = {}): Promise<MemoryBoard> {
    return this.op(async () => {
      if (input.sprintId !== undefined && input.sprint !== undefined) {
        throw new MemoryError('validation_failed', 'Pass sprint_id or sprint, not both.', {
          field: 'sprint',
        });
      }
      const projectId =
        input.projectId === undefined || input.projectId === null
          ? null
          : await this.recordId(workspaceId, input.projectId, 'project_id');
      if (projectId) {
        const project = await this.loadRecord(workspaceId, projectId);
        if (project.type !== 'project') {
          throw new MemoryError(
            'validation_failed',
            `project_id must be a project; that record is a ${project.type}.`,
            { field: 'project_id' },
          );
        }
      }
      let sprint: MemorySprint;
      if (input.sprintId !== undefined) {
        sprint = await this.loadSprint(workspaceId, normalizeMemoryId(input.sprintId, 'sprint_id'));
      } else {
        const value = input.sprint ?? 'active';
        if (typeof value !== 'string' || value.trim().length === 0) {
          throw new MemoryError(
            'validation_failed',
            'sprint must be active, current, next or a sprint slug.',
            { field: 'sprint' },
          );
        }
        sprint = await this.findSprint(workspaceId, projectId, value, 'sprint');
      }
      const projects = new Map<string, MemoryRecord | null>();
      const projectOf = async (task: MemoryRecord): Promise<MemoryRecord | null> => {
        const id = await this.projectIdOf(workspaceId, task.id);
        if (!id) return null;
        if (!projects.has(id)) projects.set(id, await this.db.getRecord(workspaceId, id));
        return projects.get(id) ?? null;
      };
      const all = await this.sprintTasks(workspaceId, sprint.id);
      let tasks = all;
      if (projectId) {
        tasks = [];
        for (const task of all) {
          if ((await projectOf(task))?.id === projectId) tasks.push(task);
        }
      }
      // Inside a status: manual order, then priority, then most recent.
      tasks = [...tasks].sort((left, right) => {
        const leftOrder = recordSortOrder(left);
        const rightOrder = recordSortOrder(right);
        if (leftOrder !== rightOrder) {
          if (leftOrder === null) return 1;
          if (rightOrder === null) return -1;
          return leftOrder - rightOrder;
        }
        const byPriority = recordPriorityRank(left) - recordPriorityRank(right);
        if (byPriority !== 0) return byPriority;
        const toKey = (record: MemoryRecord): SortKey => ({
          rank: null,
          order: null,
          updated: record.updatedAt.getTime(),
          id: record.id,
        });
        return compareKeys('recent', toKey(left), toKey(right));
      });
      const max = MEMORY_SPRINT_LIMITS.sprintTasksMax;
      const custom = await this.customStatusIndex(workspaceId);
      const columns = (
        await this.statusColumns(workspaceId, projectId ?? sprint.projectId ?? null, tasks, custom)
      ).map((column) => ({ ...column, tasks: [] as MemoryBoardTask[] }));
      const hubIds = await this.urlHubIds(workspaceId);
      for (const task of tasks.slice(0, max)) {
        const project = await projectOf(task);
        const entry: MemoryBoardTask = {
          task: await this.present(workspaceId, task, hubIds),
          project: project
            ? {
                id: project.id,
                title: project.title,
                key: project.key ?? null,
                ref: await this.refOf(workspaceId, project),
              }
            : null,
        };
        columns.find((item) => item.status === task.status)!.tasks.push(entry);
      }
      return {
        // Counts cover the whole sprint, also when the board shows one project.
        sprint: await this.presentSprint(workspaceId, this.withCounts(sprint, all, custom)),
        columns,
        tasksTruncated: tasks.length > max,
      };
    });
  }

  /**
   * Fold sprints into one (ADR 0132). Every source's tasks move to the target.
   * Planned sources are archived; completed sources stay completed. Every source
   * gets mergedIntoSprintId. Active and archived sources are refused.
   */
  async mergeSprints(
    workspaceId: string,
    actor: Actor,
    input: MemorySprintMergeInput,
  ): Promise<MemorySprintMergeResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      if (!Array.isArray(input?.sourceSprintIds) || input.sourceSprintIds.length === 0) {
        throw new MemoryError(
          'validation_failed',
          'source_sprint_ids must list 1 or more sprint ids.',
          { field: 'source_sprint_ids' },
        );
      }
      if (input.sourceSprintIds.length > MEMORY_SPRINT_LIMITS.mergeSourcesMax) {
        throw new MemoryError(
          'validation_failed',
          `source_sprint_ids can list at most ${MEMORY_SPRINT_LIMITS.mergeSourcesMax} sprints.`,
          { field: 'source_sprint_ids' },
        );
      }
      const targetId = normalizeMemoryId(input.targetSprintId, 'target_sprint_id');
      const sourceIds = [
        ...new Set(input.sourceSprintIds.map((id) => normalizeMemoryId(id, 'source_sprint_ids'))),
      ];
      if (sourceIds.includes(targetId)) {
        throw new MemoryError(
          'sprint_rule_violation',
          'target_sprint_id cannot also be a source.',
          {
            field: 'source_sprint_ids',
          },
        );
      }
      // Task revisions record the caller's reason, else the action name (ADR 0132).
      const reason = normalizeReason(input.reason, false) ?? MEMORY_DEFAULT_REASONS.sprint_merge;
      const result = await this.write(
        workspaceId,
        async (now): Promise<MemorySprintMergeResult> => {
          const target = await this.loadSprint(workspaceId, targetId);
          this.assertSprintOpen(target);
          const sources: MemorySprint[] = [];
          for (const id of sourceIds) sources.push(await this.loadSprint(workspaceId, id));
          for (const source of sources) {
            if (source.archivedAt) {
              throw new MemoryError(
                'sprint_rule_violation',
                `The sprint "${source.name}" is archived.`,
                { sprintId: source.id },
              );
            }
            if (source.status === 'active') {
              throw new MemoryError(
                'sprint_rule_violation',
                `The sprint "${source.name}" is active. Complete it before merging it.`,
                { sprintId: source.id },
              );
            }
          }
          const movedTaskIds: string[] = [];
          const after: MemorySprint[] = [];
          // Every source task moves to the target, completed sources included.
          // Completed sources are marked merged and stay completed; planned
          // sources are archived as merged (ADR 0132).
          for (const source of sources) {
            for (const task of await this.db.listRecords(workspaceId, {
              sprintId: source.id,
              includeArchived: true,
            })) {
              this.assertSprintTakesTasks(target, await this.projectIdOf(workspaceId, task.id));
              await this.moveTask(workspaceId, actor, task, target.id, reason, now);
              movedTaskIds.push(task.id);
            }
            after.push(
              await this.saveSprint(
                actor,
                source,
                source.status === 'completed'
                  ? { mergedIntoSprintId: target.id }
                  : { archivedAt: now, mergedIntoSprintId: target.id },
                now,
              ),
            );
          }
          return { sprint: target, sources: after, movedTaskIds };
        },
      );
      return {
        sprint: await this.presentSprint(workspaceId, await this.loadSprint(workspaceId, targetId)),
        sources: await this.presentSprints(workspaceId, result.sources),
        movedTaskIds: result.movedTaskIds,
      };
    });
  }

  // ----------------------------------------------------------------- assignees

  /**
   * People and Agents a task can be assigned to: configured members, Agents that
   * wrote to this memory or are assigned, and free-text names in use.
   */
  async listAssignees(workspaceId: string): Promise<MemoryAssigneeOption[]> {
    return this.op(async () => {
      const options = new Map<string, MemoryAssigneeOption>();
      const add = (option: Omit<MemoryAssigneeOption, 'taskCount'>, open: number) => {
        const key = option.id ? `${option.kind}:${option.id}` : `text:${option.name.toLowerCase()}`;
        const seen = options.get(key);
        if (seen) seen.taskCount += open;
        else options.set(key, { ...option, taskCount: open });
      };
      for (const member of await this.memberList(workspaceId)) {
        add({ kind: 'member', id: member.userId.toLowerCase(), name: member.name }, 0);
      }
      const agents =
        (await this.agentList(workspaceId)) ?? (await this.db.listRevisionAgents(workspaceId));
      for (const agent of agents) {
        add({ kind: 'agent', id: agent.agentConnectionId, name: agent.name }, 0);
      }
      const usage = this.db.listAssigneeUsage
        ? await this.db.listAssigneeUsage(workspaceId)
        : await this.assigneeUsageLocally(workspaceId);
      for (const row of usage) {
        add(
          row.id === undefined
            ? { kind: row.kind, name: row.name }
            : { kind: row.kind, id: row.id, name: row.name },
          row.openTaskCount,
        );
      }
      return [...options.values()].sort((left, right) => {
        const a = left.name.toLowerCase();
        const b = right.name.toLowerCase();
        if (a !== b) return a < b ? -1 : 1;
        return left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : 0;
      });
    });
  }

  private async assigneeUsageLocally(workspaceId: string): Promise<MemoryAssigneeUsage[]> {
    const rows = new Map<string, MemoryAssigneeUsage>();
    const custom = await this.customStatusIndex(workspaceId);
    for (const task of await this.db.listRecords(workspaceId, { type: 'task' })) {
      const name = typeof task.fields.assignee === 'string' ? task.fields.assignee : null;
      if (!name) continue;
      const open = isFinishedTaskStatus(task.status, custom.get(task.id)) ? 0 : 1;
      const row: MemoryAssigneeUsage = task.assigneeUserId
        ? { kind: 'member', id: task.assigneeUserId, name, openTaskCount: 0 }
        : task.assigneeAgentConnectionId
          ? { kind: 'agent', id: task.assigneeAgentConnectionId, name, openTaskCount: 0 }
          : { kind: 'text', name, openTaskCount: 0 };
      const key = row.id ? `${row.kind}:${row.id}` : `text:${name.toLowerCase()}`;
      const seen = rows.get(key) ?? rows.set(key, row).get(key)!;
      seen.openTaskCount += open;
    }
    return [...rows.values()];
  }

  // --------------------------------------------------------------------- batch

  /**
   * Run up to 100 write operations. Atomic (the default) runs them in one
   * transaction: the first failure rolls everything back and names its index.
   * Otherwise each runs on its own and fails on its own. An id written as
   * `@<client_ref>` is swapped for the id an earlier operation produced.
   */
  async commitBatch(
    workspaceId: string,
    actor: Actor,
    input: MemoryBatchInput,
  ): Promise<MemoryBatchResult> {
    return this.op(async () => {
      actor = await this.authorize(workspaceId, actor);
      const operations = input?.operations;
      if (!Array.isArray(operations) || operations.length === 0) {
        throw new MemoryError('validation_failed', 'operations must list 1 or more operations.', {
          field: 'operations',
        });
      }
      if (operations.length > MEMORY_LIMITS.batchMax) {
        throw new MemoryError(
          'validation_failed',
          `operations can list at most ${MEMORY_LIMITS.batchMax} operations.`,
          { field: 'operations' },
        );
      }
      if (input.atomic !== undefined && typeof input.atomic !== 'boolean') {
        throw new MemoryError('validation_failed', 'atomic must be true or false.', {
          field: 'atomic',
        });
      }
      const atomic = input.atomic !== false;
      const seenRefs = new Set<string>();
      operations.forEach((operation, index) => {
        if (!operation || typeof operation !== 'object') {
          throw new MemoryError('validation_failed', `operations[${index}] must be an object.`, {
            field: 'operations',
            index,
          });
        }
        if (!(MEMORY_BATCH_ACTIONS as readonly string[]).includes(operation.action)) {
          throw new MemoryError(
            'validation_failed',
            `operations[${index}].action must be one of: ${MEMORY_BATCH_ACTIONS.join(', ')}.`,
            { field: 'operations', index },
          );
        }
        if (operation.clientRef !== undefined) {
          const ref = operation.clientRef;
          if (
            typeof ref !== 'string' ||
            !/^[A-Za-z0-9_.:-]+$/.test(ref) ||
            ref.length > MEMORY_LIMITS.clientRefMax
          ) {
            throw new MemoryError(
              'validation_failed',
              `operations[${index}].client_ref must be letters, digits, _ . : or - (at most ${MEMORY_LIMITS.clientRefMax}).`,
              { field: 'client_ref', index },
            );
          }
          if (seenRefs.has(ref)) {
            throw new MemoryError(
              'validation_failed',
              `operations[${index}].client_ref "${ref}" is already used by an earlier operation.`,
              { field: 'client_ref', index },
            );
          }
          seenRefs.add(ref);
        }
      });

      const refs = new Map<string, { id: string; ref: string | null }>();
      const results: MemoryBatchItem[] = [];
      const runOne = async (
        operation: MemoryBatchOperation,
        index: number,
      ): Promise<MemoryBatchOperationResult> => {
        const resolved = this.resolveClientRefs(operation, refs, index);
        const result = await this.runOperation(workspaceId, actor, resolved);
        if (operation.clientRef !== undefined) {
          const produced = batchResultId(result);
          if (produced) {
            refs.set(operation.clientRef, {
              id: produced.id,
              ref: produced.record ? (produced.record.ref ?? null) : null,
            });
          }
        }
        return result;
      };

      if (atomic) {
        await this.inTransaction(workspaceId, async () => {
          for (const [index, operation] of operations.entries()) {
            try {
              results.push({
                index,
                action: operation.action,
                ok: true,
                result: await runOne(operation, index),
              });
            } catch (error) {
              if (!isMemoryError(error)) throw error;
              throw new MemoryError(
                error.code,
                `Operation ${index} (${operation.action}) failed, so nothing in the batch was saved: ${error.message}`,
                { ...error.details, index, action: operation.action },
              );
            }
          }
        });
      } else {
        for (const [index, operation] of operations.entries()) {
          try {
            results.push({
              index,
              action: operation.action,
              ok: true,
              result: await runOne(operation, index),
            });
          } catch (error) {
            if (!isMemoryError(error)) throw error;
            results.push({ index, action: operation.action, ok: false, error });
          }
        }
      }
      await this.settleUnresolved(workspaceId, results);
      return { atomic, results, clientRefs: Object.fromEntries(refs) };
    });
  }

  /** Drop the unresolved wikilinks that a later operation of the batch gave a target. */
  private async settleUnresolved(
    workspaceId: string,
    results: readonly MemoryBatchItem[],
  ): Promise<void> {
    for (const item of results) {
      if (!item.ok || !('unresolvedLinks' in item.result) || !item.result.unresolvedLinks) continue;
      const { result } = item;
      const links = result.unresolvedLinks!.map((link) => ({ ...link, label: null, column: 0 }));
      const { unresolved } = await this.resolveWikilinks(
        workspaceId,
        await this.wikilinkSource(workspaceId, links),
        result.record.id,
        links,
      );
      if (unresolved.length > 0) result.unresolvedLinks = unresolved;
      else delete result.unresolvedLinks;
    }
  }

  /** Swap `@ref` ids in the id fields of one operation. */
  private resolveClientRefs(
    operation: MemoryBatchOperation,
    refs: Map<string, { id: string }>,
    index: number,
  ): MemoryBatchOperation {
    const swap = (value: unknown): unknown => {
      if (typeof value !== 'string' || !value.startsWith('@')) return value;
      const found = refs.get(value.slice(1));
      if (!found) {
        throw new MemoryError(
          'validation_failed',
          `operations[${index}] refers to ${value}, which no earlier operation set as its client_ref. Refs only point backwards.`,
          { field: 'client_ref', index, ref: value },
        );
      }
      return found.id;
    };
    const ID_KEYS = [
      'id',
      'fromId',
      'toId',
      'parentProjectId',
      'projectId',
      'sprintId',
      'targetSprintId',
      'nextSprintId',
    ];
    const LIST_KEYS = ['taskIds', 'sourceSprintIds'];
    const swapObject = (object: Record<string, unknown>): Record<string, unknown> => {
      const out = { ...object };
      for (const key of ID_KEYS) if (key in out) out[key] = swap(out[key]);
      for (const key of LIST_KEYS) {
        if (Array.isArray(out[key])) out[key] = (out[key] as unknown[]).map(swap);
      }
      if (out.assignee && typeof out.assignee === 'object') {
        const assignee = { ...(out.assignee as Record<string, unknown>) };
        for (const key of ['agentConnectionId', 'agent_connection_id', 'agent_id']) {
          if (key in assignee) assignee[key] = swap(assignee[key]);
        }
        out.assignee = assignee;
      }
      return out;
    };
    if ('change' in operation) {
      return { ...operation, change: swapObject(operation.change as never) as never };
    }
    return {
      ...operation,
      input: swapObject(operation.input as never) as never,
    } as MemoryBatchOperation;
  }

  /** One batch operation through the same code path as the single call. */
  private async runOperation(
    workspaceId: string,
    actor: Actor,
    operation: MemoryBatchOperation,
  ): Promise<MemoryBatchOperationResult> {
    switch (operation.action) {
      case 'create':
      case 'update':
      case 'archive':
      case 'unarchive':
      case 'link':
      case 'unlink': {
        const change = operation.change;
        if (!change || change.kind !== operation.action) {
          throw new MemoryError(
            'validation_failed',
            `change.kind must be ${operation.action} for a ${operation.action} operation.`,
            { field: 'change.kind' },
          );
        }
        return await this.commitChange(workspaceId, actor, { change });
      }
      case 'sprint_create':
        return await this.createSprint(workspaceId, actor, operation.input);
      case 'sprint_update':
        return await this.updateSprint(
          workspaceId,
          actor,
          operation.input?.sprintId,
          operation.input?.expectedRevision,
          operation.input?.reason,
          operation.input?.patch,
        );
      case 'sprint_start':
        return await this.startSprint(
          workspaceId,
          actor,
          operation.input?.sprintId,
          operation.input?.reason,
        );
      case 'sprint_assign':
        return await this.assignSprint(workspaceId, actor, operation.input);
      case 'sprint_complete':
        return await this.completeSprint(workspaceId, actor, operation.input);
      case 'sprint_archive':
        return await this.archiveSprint(
          workspaceId,
          actor,
          operation.input?.sprintId,
          operation.input?.reason,
        );
      case 'add_company_hub':
        return await this.addHub(workspaceId, actor, operation.input);
      case 'remove_company_hub':
        return await this.removeHub(workspaceId, actor, operation.input);
      default:
        return await this.mergeSprints(workspaceId, actor, operation.input);
    }
  }

  /** Resolve the search sprint filters to a predicate. */
  private async sprintFilter(
    workspaceId: string,
    projectId: string | null,
    sprintId: string | undefined,
    sprint: string | undefined,
  ): Promise<RecordFilter | null> {
    if (sprintId !== undefined && sprint !== undefined) {
      throw new MemoryError('validation_failed', 'Pass sprint_id or sprint, not both.', {
        field: 'sprint',
      });
    }
    if (sprintId !== undefined) {
      const id = normalizeMemoryId(sprintId, 'sprint_id');
      await this.loadSprint(workspaceId, id);
      return { sprintIds: [id] };
    }
    if (sprint === undefined) return null;
    if (typeof sprint !== 'string' || sprint.trim().length === 0) {
      throw new MemoryError(
        'validation_failed',
        'sprint must be backlog, active, current, next, future or a sprint slug.',
        { field: 'sprint' },
      );
    }
    const value = sprint.trim().toLowerCase();
    if (value === 'backlog') {
      return { backlog: true };
    }
    const alias = parseSprintStatusFilter(value);
    if (alias && alias !== 'planned' && alias !== 'completed' && alias !== 'done') {
      // active/current, next, future: across this project's sprints and workspace
      // sprints, or across every sprint without a project.
      const scoped = projectId
        ? [
            ...(await this.db.listSprints(workspaceId, { projectId })),
            ...(await this.db.listSprints(workspaceId, { projectId: null })),
          ]
        : await this.db.listSprints(workspaceId, {});
      return {
        sprintIds: (await this.presentSprints(workspaceId, scoped))
          .filter((item) => sprintMatchesStatusFilter(item.status, item.label!, alias))
          .map((item) => item.id),
      };
    }
    let found: MemorySprint;
    try {
      found = await this.findSprint(workspaceId, projectId, value, 'sprint');
    } catch (error) {
      // A search filter that names no sprint is a bad argument, as before.
      if (isMemoryError(error) && error.code === 'not_found') {
        throw new MemoryError('validation_failed', error.message, { field: 'sprint' });
      }
      throw error;
    }
    return { sprintIds: [found.id] };
  }
}

/** The id a batch operation produced, for client_ref. */
function batchResultId(
  result: MemoryBatchOperationResult,
): { id: string; record?: MemoryRecord } | null {
  if ('record' in result && result.record && 'type' in result.record) {
    return { id: result.record.id, record: result.record };
  }
  if ('sprint' in result && result.sprint) return { id: result.sprint.id };
  if ('completed' in result) {
    return result.completed ? { id: result.sprint.id } : { id: result.preview.sprint.id };
  }
  if ('id' in result && 'slug' in result) return { id: result.id };
  return null;
}
