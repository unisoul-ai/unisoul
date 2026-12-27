/** Agent memory types and constants. No storage imports, so any store can share them. */
import type { RecordFile, WorkspaceFile } from './files.js';

export const MEMORY_RECORD_TYPES = [
  'project',
  'task',
  'note',
  'decision',
  'person',
  'concept',
  'source',
] as const;
export type MemoryRecordType = (typeof MEMORY_RECORD_TYPES)[number];

export const MEMORY_PROJECT_STATUSES = ['planned', 'active', 'paused', 'done', 'archived'] as const;
/** The task statuses of a project that defines none of its own, in board order. */
export const MEMORY_TASK_STATUSES = [
  'not_started',
  'in_progress',
  'waiting',
  'on_hold',
  'done',
  'archived',
] as const;
/**
 * What a task status means, whatever a project calls it. `done` counts as
 * finished when a sprint completes; the others do not.
 */
export const MEMORY_TASK_STATUS_CATEGORIES = ['todo', 'active', 'waiting', 'done'] as const;
export type MemoryTaskStatusCategory = (typeof MEMORY_TASK_STATUS_CATEGORIES)[number];

/** One entry of a project's `fields.statuses`. */
export interface MemoryTaskStatusDefinition {
  /** What a task stores: lowercase letters, digits and single underscores. */
  key: string;
  label: string;
  category: MemoryTaskStatusCategory;
  /** A colour hint for a view, for example `info` or `success`. */
  tone?: string;
}

/** A board column's status. `archived` has no category. */
export interface MemoryStatusColumn {
  status: string;
  label: string;
  category?: MemoryTaskStatusCategory;
  tone?: string;
}

export const MEMORY_NOTE_STATUSES = ['active'] as const;
export const MEMORY_DECISION_STATUSES = ['proposed', 'accepted', 'superseded'] as const;
/** People, concepts and sources, like notes, are only ever active (or archived). */
export const MEMORY_PERSON_STATUSES = ['active'] as const;
export const MEMORY_CONCEPT_STATUSES = ['active'] as const;
export const MEMORY_SOURCE_STATUSES = ['active'] as const;

/** Statuses per record type. For tasks, the defaults: a project can define its own. */
export const MEMORY_STATUSES_BY_TYPE: Readonly<Record<MemoryRecordType, readonly string[]>> = {
  project: MEMORY_PROJECT_STATUSES,
  task: MEMORY_TASK_STATUSES,
  note: MEMORY_NOTE_STATUSES,
  decision: MEMORY_DECISION_STATUSES,
  person: MEMORY_PERSON_STATUSES,
  concept: MEMORY_CONCEPT_STATUSES,
  source: MEMORY_SOURCE_STATUSES,
};

export const MEMORY_DEFAULT_STATUS: Readonly<Record<MemoryRecordType, string>> = {
  project: 'planned',
  task: 'not_started',
  note: 'active',
  decision: 'proposed',
  person: 'active',
  concept: 'active',
  source: 'active',
};

/** Status set by archive for types that carry an `archived` status. */
export const MEMORY_ARCHIVED_STATUS = 'archived';
export const MEMORY_TYPES_WITH_ARCHIVED_STATUS: readonly MemoryRecordType[] = ['project', 'task'];

export const MEMORY_TASK_PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
export type MemoryTaskPriority = (typeof MEMORY_TASK_PRIORITIES)[number];
/**
 * @deprecated New tasks no longer default to a priority: a task without one has
 * no priority (`null`). Kept for callers that still import it.
 */
export const MEMORY_DEFAULT_TASK_PRIORITY: MemoryTaskPriority = 'medium';
/** The search `priority` value that finds tasks with no priority. */
export const MEMORY_NO_PRIORITY = 'none';
/** Sort order for priority sorting: no priority sorts after low. */
export const MEMORY_PRIORITY_SORT_ORDER: readonly (MemoryTaskPriority | null)[] = [
  'urgent',
  'high',
  'medium',
  'low',
  null,
];

/**
 * Where a record belongs: `knowledge` (what the workspace knows) or `project`
 * (work). Derived on read; see `deriveMemorySpace` for the rules.
 */
export const MEMORY_SPACES = ['knowledge', 'project'] as const;
export type MemorySpace = (typeof MEMORY_SPACES)[number];

/** Allowed `fields` keys per type. Unknown keys are rejected. */
export const MEMORY_FIELD_KEYS: Readonly<Record<MemoryRecordType, readonly string[]>> = {
  project: ['statuses'],
  task: ['priority', 'area', 'assignee', 'due', 'order'],
  note: ['space'],
  decision: ['decided_on', 'space'],
  person: ['role', 'org', 'space'],
  concept: ['space'],
  source: ['url', 'author', 'published_on', 'file_id', 'space'],
};

/** Link types a caller can create and remove. */
export const MEMORY_MANUAL_LINK_TYPES = [
  'contains',
  'depends_on',
  'related_to',
  'references',
  'supersedes',
] as const;
export type MemoryManualLinkType = (typeof MEMORY_MANUAL_LINK_TYPES)[number];
/** Every link type. `mentions` is derived: the engine keeps it in step with the body's wikilinks. */
export const MEMORY_LINK_TYPES = [...MEMORY_MANUAL_LINK_TYPES, 'mentions'] as const;
export type MemoryLinkType = (typeof MEMORY_LINK_TYPES)[number];

export const MEMORY_CHANGE_KINDS = ['create', 'update', 'archive', 'unarchive'] as const;
export type MemoryRevisionKind = (typeof MEMORY_CHANGE_KINDS)[number];

export const MEMORY_LIMITS = {
  titleMax: 200,
  bodyMax: 100_000,
  tagMax: 40,
  tagsMax: 20,
  areaMax: 80,
  /** Other names of a record, for wikilinks. */
  aliasMax: 120,
  aliasesMax: 10,
  /** Person role and org, source author. */
  fieldTextMax: 200,
  sourceUrlMax: 2_000,
  /** Statuses one project can define. */
  statusesMax: 20,
  statusKeyMax: 40,
  statusLabelMax: 60,
  statusToneMax: 40,
  assigneeMax: 80,
  reasonMax: 500,
  clientMax: 80,
  actorNameMax: 200,
  searchLimitDefault: 25,
  searchLimitMax: 100,
  historyLimitDefault: 20,
  historyLimitMax: 100,
  queryMax: 500,
  /** Operations in one batch write. */
  batchMax: 100,
  clientRefMax: 80,
  /** Local Agent ids that are not uuids (assignees). */
  agentIdMax: 120,
  /** Knowledge Hub slugs. */
  hubSlugMax: 80,
  /** Knowledge Hubs in one workspace. */
  hubsMax: 50,
} as const;

/** Project keys: an upper-case letter, then 1 to 5 upper-case letters or digits (DEV, WEB2). */
export const MEMORY_PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/;

export const MEMORY_ERROR_CODES = [
  'validation_failed',
  'secret_detected',
  'not_found',
  'revision_conflict',
  'record_archived',
  'link_rule_violation',
  'parent_conflict',
  'cycle_detected',
  /** Sprints: another sprint in the project is already active. */
  'sprint_active_conflict',
  /** Sprints: the sprint is completed and read-only. */
  'sprint_completed',
  /** Sprints: a sprint rule was broken (wrong project, not a task, wrong status). */
  'sprint_rule_violation',
  /** Files: the bytes are missing from storage or no longer match the File's hash. */
  'file_content_unavailable',
  /** Files: the File is external, so its bytes are not here. The details say where it is. */
  'file_external',
] as const;
export type MemoryErrorCode = (typeof MEMORY_ERROR_CODES)[number];

/**
 * The one error type a MemoryStore throws for expected failures. `message` is
 * safe to show to an Agent: no SQL and no ids from other workspaces.
 */
export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: MemoryErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'MemoryError';
    this.code = code;
    this.details = details;
  }
}

export function isMemoryError(error: unknown): error is MemoryError {
  return error instanceof MemoryError;
}

export interface TaskFields {
  /** Absent when the task has no priority. */
  priority?: MemoryTaskPriority;
  area?: string;
  assignee?: string;
  /** YYYY-MM-DD */
  due?: string;
  order?: number;
}

export interface ProjectFields {
  /** The project's own task statuses, in board order. Absent: the defaults. */
  statuses?: MemoryTaskStatusDefinition[];
}

export interface NoteFields {
  /** Puts the note in this space whatever it is linked to. Absent: derived. */
  space?: MemorySpace;
}

export interface DecisionFields {
  /** YYYY-MM-DD */
  decided_on?: string;
  /** Puts the decision in this space whatever it is linked to. Absent: derived. */
  space?: MemorySpace;
}

export interface PersonFields {
  role?: string;
  org?: string;
  space?: MemorySpace;
}

export interface ConceptFields {
  space?: MemorySpace;
}

export interface SourceFields {
  /** An http(s) address. */
  url?: string;
  author?: string;
  /** YYYY-MM-DD */
  published_on?: string;
  /** The File this source is about. Kept as a citation of that File. */
  file_id?: string;
  space?: MemorySpace;
}

export type MemoryFields = Record<string, unknown>;

/** Patch values: `null` clears an optional field (priority included: the task then has none). */
export type MemoryFieldsPatch = Record<string, unknown>;

/**
 * Who made a change. Locally only `name` (and optionally `client`) matter.
 * A hosted store passes the Agent connection and the person behind it; both
 * are recorded as provenance and never used to allow or deny a write here.
 */
export interface MemoryActor {
  agentConnectionId?: string | null;
  name: string;
  client?: string | null;
  /** The person behind the Agent, when the host knows it. Provenance only. */
  userId?: string | null;
}

/**
 * Which workspace a call reads or writes. Local stores have one implicit
 * workspace (LOCAL_WORKSPACE_ID), so callers can leave it out. A hosted store
 * passes the workspace of the Agent connection on every call.
 */
export interface MemoryScope {
  workspaceId?: string;
}

/** Scope plus the actor for a write. The actor defaults to the store's default actor. */
export interface MemoryWriteContext extends MemoryScope {
  actor?: MemoryActor;
}

/** The workspace id local stores use when a call passes none. */
export const LOCAL_WORKSPACE_ID = '00000000-0000-0000-0000-000000000000';

export interface MemoryCreateChange {
  kind: 'create';
  type: MemoryRecordType;
  title: string;
  body?: string;
  tags?: string[];
  /** Other names `[[wikilinks]]` find this record by. */
  aliases?: string[];
  status?: string;
  fields?: MemoryFields;
  /**
   * Optional parent project (any type but a project). The record and its
   * active `contains` link are written in one transaction.
   */
  parentProjectId?: string;
  /**
   * Tasks only: a planned or active sprint. A project sprint needs parentProjectId
   * of that project; a workspace sprint takes any task.
   */
  sprintId?: string;
  /** Projects only: the key used in task refs (DEV-12). Derived from the title when omitted. */
  key?: string;
  /** Tasks only: a linked person or Agent, free text, or null for nobody. */
  assignee?: MemoryAssigneeInput;
}

/**
 * Who a task is assigned to, as a write takes it: a workspace member
 * (`userId`), an Agent (`agentConnectionId`; locally any Agent id), free text,
 * or null for nobody. `name` is needed for an Agent the store has not seen.
 */
export type MemoryAssigneeInput =
  string | null | { userId: string; name?: string } | { agentConnectionId: string; name?: string };

export const MEMORY_ASSIGNEE_KINDS = ['member', 'agent', 'text'] as const;
export type MemoryAssigneeKind = (typeof MEMORY_ASSIGNEE_KINDS)[number];

/** Who a task is assigned to, as reads return it. `fields.assignee` mirrors `name`. */
export interface MemoryAssignee {
  kind: MemoryAssigneeKind;
  /** The member's user id or the Agent id. Absent for text. */
  id?: string;
  name: string;
}

/** A person or Agent a task can be assigned to, for the `assignees` read. */
export interface MemoryAssigneeOption extends MemoryAssignee {
  /** Open tasks assigned to them now. */
  taskCount: number;
}

export interface MemoryUpdatePatch {
  title?: string;
  body?: string;
  tags?: string[];
  /** Replaces the whole list; an empty list clears it. */
  aliases?: string[];
  status?: string;
  fields?: MemoryFieldsPatch;
  /** Projects only: a new key. Old refs keep resolving by number. */
  key?: string;
  /** Tasks only: change the assignee (null clears it). */
  assignee?: MemoryAssigneeInput;
}

export interface MemoryUpdateChange {
  kind: 'update';
  id: string;
  expectedRevision: number;
  reason: string;
  /** May be empty when sprintId moves the task and nothing else changes. */
  patch?: MemoryUpdatePatch;
  /**
   * Tasks only: a sprint id moves the task into that sprint of its
   * own project; null moves it to the backlog; undefined leaves it.
   */
  sprintId?: string | null;
  /** Tasks only: same as `patch.assignee`. Pass one or the other. */
  assignee?: MemoryAssigneeInput;
}

export interface MemoryArchiveChange {
  kind: 'archive';
  id: string;
  expectedRevision?: number;
  reason: string;
}

export interface MemoryUnarchiveChange {
  kind: 'unarchive';
  id: string;
  expectedRevision?: number;
  reason: string;
}

export interface MemoryLinkChange {
  kind: 'link';
  fromId: string;
  toId: string;
  linkType: MemoryLinkType;
  reason?: string;
  replaceParent?: boolean;
  /**
   * `contains` links to a task only: the status the task gets in the project.
   * Needed when the project does not use the task's current status.
   */
  status?: string;
}

export interface MemoryUnlinkChange {
  kind: 'unlink';
  fromId: string;
  toId: string;
  linkType: MemoryLinkType;
  reason: string;
  /**
   * `contains` links to a task only: the default status the task gets outside
   * the project. Needed when its current status is one only the project uses.
   */
  status?: string;
}

export type MemoryChange =
  | MemoryCreateChange
  | MemoryUpdateChange
  | MemoryArchiveChange
  | MemoryUnarchiveChange
  | MemoryLinkChange
  | MemoryUnlinkChange;

export interface CommitChangeInput {
  /** Defaults to LOCAL_WORKSPACE_ID. */
  workspaceId?: string;
  /** Defaults to the store's default actor. */
  actor?: MemoryActor;
  change: MemoryChange;
}

/** The content part of a record. Also the shape of a revision snapshot. */
export interface MemoryRecordContent {
  type: MemoryRecordType;
  title: string;
  body: string;
  tags: string[];
  status: string;
  fields: MemoryFields;
  /** Other names `[[wikilinks]]` find the record by. Absent when it has none. */
  aliases?: string[];
}

export interface MemorySnapshot extends MemoryRecordContent {
  archived_at: string | null;
  /**
   * Task snapshots carry the sprint (null = backlog).
   * Older snapshots have no key, which reads as backlog.
   */
  sprint_id?: string | null;
}

export interface MemoryRecord extends MemoryRecordContent {
  id: string;
  workspaceId: string;
  revision: number;
  createdAt: Date;
  createdByAgentConnectionId: string | null;
  createdByName: string;
  createdByUserId?: string | null;
  updatedAt: Date;
  updatedByAgentConnectionId: string | null;
  updatedByName: string;
  updatedByUserId?: string | null;
  archivedAt: Date | null;
  /** Tasks: the sprint the task is in. null = backlog. */
  sprintId?: string | null;
  /** Workspace-wide record number (DEV-<number>). Every record type has one. */
  number?: number | null;
  /** Projects: the key used in refs, e.g. DEV. */
  key?: string | null;
  /** Readable ref: `<project key>-<number>` inside a project, else `#<number>`. Set on reads. */
  ref?: string | null;
  /** Tasks: the linked workspace member, if any. fields.assignee holds the name. */
  assigneeUserId?: string | null;
  /** Tasks: the linked Agent, if any. fields.assignee holds the name. */
  assigneeAgentConnectionId?: string | null;
  /** Web link to the record. Only set when the store has a web base URL. */
  url?: string;
}

export interface MemoryLink {
  id: string;
  workspaceId: string;
  fromId: string;
  toId: string;
  linkType: MemoryLinkType;
  reason: string | null;
  createdAt: Date;
  createdByAgentConnectionId: string | null;
  createdByName: string;
  createdByUserId?: string | null;
  removedAt: Date | null;
  removedByAgentConnectionId: string | null;
  removedByName: string | null;
  removedByUserId?: string | null;
  removedReason: string | null;
}

export interface CommitResult {
  record: MemoryRecord;
  revision: number;
  /** The link created by `link`, or the link soft-removed by `unlink`. */
  link?: MemoryLink;
  /** The old parent link soft-removed by `link` with `replaceParent: true`. */
  replacedLink?: MemoryLink;
  /**
   * Create, update and unarchive: the body's `[[wikilinks]]` that name no
   * record, or more than one. Absent when every one resolved.
   */
  unresolvedLinks?: MemoryUnresolvedLink[];
}

/** Why a wikilink has no `mentions` link: nothing, or more than one record, has that name. */
export type MemoryUnresolvedReason = 'missing' | 'ambiguous';

export interface MemoryUnresolvedLink {
  /** The text between the brackets, without the label. */
  target: string;
  reason: MemoryUnresolvedReason;
  /** The first body line with it, from 1. */
  line: number;
}

/** Reader-facing labels: outgoing / incoming per link type; `related` both ways. */
export type MemoryLinkLabel =
  | 'contains'
  | 'part of'
  | 'depends on'
  | 'blocks'
  | 'related'
  | 'references'
  | 'referenced by'
  | 'supersedes'
  | 'superseded by'
  | 'mentions'
  | 'mentioned by';

export interface MemoryLinkView {
  linkId: string;
  linkType: MemoryLinkType;
  label: MemoryLinkLabel;
  reason: string | null;
  createdAt: Date;
  createdByName: string;
  createdByUserId?: string | null;
  other: {
    id: string;
    type: MemoryRecordType;
    title: string;
    status: string;
    archived: boolean;
    number?: number | null;
    ref?: string | null;
    url?: string;
  };
}

export interface MemoryRecordWithLinks {
  record: MemoryRecord;
  linksOut: MemoryLinkView[];
  linksIn: MemoryLinkView[];
  /**
   * The record's Knowledge Hub entry, or null when it is not a hub. Set by
   * stores that support Knowledge Hubs. An archived record keeps its entry
   * (unarchive brings the hub back) but is left out of hub lists.
   */
  hub?: MemoryHub | null;
  /** The record's derived space. Set by the stores in this package. */
  space?: MemorySpace;
  /** The Files the record cites. Absent when it cites none. */
  files?: RecordFile[];
}

/**
 * How a read treats Knowledge Hub records: `exclude` leaves them out, `only`
 * returns just them. Leave it out for all records.
 */
export const MEMORY_HUB_FILTERS = ['exclude', 'only'] as const;
export type MemoryHubFilter = (typeof MEMORY_HUB_FILTERS)[number];

export interface MemorySearchOptions {
  query?: string;
  type?: MemoryRecordType;
  status?: string;
  /** A priority, or `none` for tasks without one. */
  priority?: MemoryTaskPriority | typeof MEMORY_NO_PRIORITY;
  tag?: string;
  projectId?: string;
  /** Tasks whose fields.assignee matches, case-insensitive after trim. */
  assignee?: string;
  /** Tasks linked to this member or Agent id. */
  assigneeId?: string;
  /**
   * Tasks assigned to the caller: its Agent connection, else its user, else
   * (locally) an Agent or text assignee with the caller's name.
   */
  assignedToMe?: boolean;
  /** `priority` sorts urgent first and tasks without a priority last. Default: relevance or recency. */
  sort?: 'priority';
  /** Tasks whose fields.area matches, case-insensitive after trim. */
  area?: string;
  /** ISO 8601 date (YYYY-MM-DD, 00:00Z) or datetime with Z or an offset; updated_at >= it. */
  updatedSince?: string;
  /** Tasks in this sprint. */
  sprintId?: string;
  /**
   * `backlog` (tasks with no sprint), `active` or `current` (tasks in an active
   * sprint), `next` or `future` (by sprint label), or a sprint slug: a project
   * sprint with projectId, else a workspace sprint.
   */
  sprint?: string;
  /** Leave Knowledge Hubs out, or return only them. Default: all records. */
  hub?: MemoryHubFilter;
  /** Only records in this space. Default: all records. */
  space?: MemorySpace;
  includeArchived?: boolean;
  limit?: number;
  cursor?: string | null;
}

export interface MemorySprintRef {
  id: string;
  name: string;
  slug?: string;
  status: MemorySprintStatus;
  label?: MemorySprintLabel;
  /** null for a workspace sprint. */
  projectId?: string | null;
  url?: string;
}

export interface MemorySearchHit {
  record: MemoryRecord;
  /** The task's sprint, or null (backlog, or not a task). */
  sprint?: MemorySprintRef | null;
  /** Text relevance (higher is better), only when a text query was given. */
  rank: number | null;
  /**
   * The record is a Knowledge Hub. Always set by the stores in this package;
   * absent from a store written before it, which reads as false. An archived
   * hub keeps its entry, so it is still true.
   */
  isCompanyHub?: boolean;
  /** The record's space. Only set when the search filtered by `space`. */
  space?: MemorySpace;
}

export interface MemorySearchResult {
  items: MemorySearchHit[];
  nextCursor: string | null;
}

export interface MemoryHistoryOptions {
  limit?: number;
  beforeRevision?: number;
}

export interface MemoryRevision {
  id: string;
  recordId: string;
  revision: number;
  changeKind: MemoryRevisionKind;
  reason: string | null;
  snapshot: MemorySnapshot;
  contentSha256: string;
  agentConnectionId: string | null;
  actorName: string;
  actorUserId?: string | null;
  client: string | null;
  createdAt: Date;
}

/** The `contains` parent of a record, for list views. */
export interface MemoryParentProject {
  id: string;
  title: string;
  key?: string | null;
}

export interface MemorySummaryOptions {
  includeArchived?: boolean;
  /**
   * Summarize the workspace without its Knowledge Hubs, or only them: totals,
   * the project list and each project's task count. Default: all records.
   */
  hub?: MemoryHubFilter;
  /** Summarize only this space, the same way. Default: all records. */
  space?: MemorySpace;
}

/** Workspace counts and the project list, for a list or overview page. */
export interface MemorySummary {
  total: number;
  byType: Record<MemoryRecordType, number>;
  /** Counts keyed by type, then status. */
  byStatus: Record<MemoryRecordType, Record<string, number>>;
  projects: Array<{
    id: string;
    title: string;
    status: string;
    archived: boolean;
    /** Tasks the project contains (archived tasks only with includeArchived). */
    taskCount: number;
  }>;
}

// ---------------------------------------------------------------- sprints

export const MEMORY_SPRINT_STATUSES = ['planned', 'active', 'completed'] as const;
export type MemorySprintStatus = (typeof MEMORY_SPRINT_STATUSES)[number];

/**
 * Labels people expect. Stored statuses stay planned, active and completed:
 * active is Current, the first planned sprint by position is Next, later
 * planned sprints are Future, completed is Done.
 */
export const MEMORY_SPRINT_LABELS = ['Current', 'Next', 'Future', 'Done'] as const;
export type MemorySprintLabel = (typeof MEMORY_SPRINT_LABELS)[number];

/** Read filter aliases: current = active, next and future by label, done = completed. */
export const MEMORY_SPRINT_STATUS_ALIASES = ['current', 'next', 'future', 'done'] as const;
export type MemorySprintStatusFilter =
  MemorySprintStatus | (typeof MEMORY_SPRINT_STATUS_ALIASES)[number];

/** Which sprints `listSprints` returns when no project is given. */
export type MemorySprintListScope = 'workspace' | 'all';

/**
 * Default task statuses that count as finished when a sprint completes. For a
 * project with its own statuses use `isFinishedTaskStatus(status, project)`.
 */
export const MEMORY_SPRINT_FINISHED_STATUSES: readonly string[] = ['done', 'archived'];

export const MEMORY_SPRINT_LIMITS = {
  nameMax: 120,
  slugMax: 120,
  goalMax: 500,
  assignMax: 50,
  /** Tasks returned with one sprint read. */
  sprintTasksMax: 500,
  /** Source sprints in one sprint_merge. */
  mergeSourcesMax: 50,
} as const;

export interface MemorySprintCompletionStats {
  total: number;
  /** Tasks in a `done` category status of their project. */
  done: number;
  unfinished: number;
  moved_to: { sprint_id: string | null; count: number };
  by_status: Record<string, number>;
  started_at: string | null;
  completed_at: string;
}

export interface MemorySprint {
  id: string;
  workspaceId: string;
  /** The project, or null for a workspace sprint that takes tasks from any project. */
  projectId: string | null;
  name: string;
  slug: string;
  goal: string | null;
  /** YYYY-MM-DD */
  startsOn: string | null;
  endsOn: string | null;
  status: MemorySprintStatus;
  position: number;
  revision: number;
  startedAt: Date | null;
  completedAt: Date | null;
  completionStats: MemorySprintCompletionStats | null;
  archivedAt: Date | null;
  createdAt: Date;
  createdByAgentConnectionId: string | null;
  createdByUserId: string | null;
  createdByName: string;
  updatedAt: Date;
  updatedByAgentConnectionId: string | null;
  updatedByUserId: string | null;
  updatedByName: string;
  /** Set when sprint_merge folded this sprint into another. */
  mergedIntoSprintId?: string | null;
  /** Current, Next, Future or Done. Set on reads. */
  label?: MemorySprintLabel;
  /** Web link. Only set when the store has a web base URL. */
  url?: string;
}

/** A sprint plus live task counts (all tasks in the sprint, archived tasks under `archived`). */
export interface MemorySprintWithCounts extends MemorySprint {
  counts: { total: number; done: number; unfinished: number; byStatus: Record<string, number> };
}

export interface MemorySprintDetail {
  sprint: MemorySprintWithCounts;
  tasks: MemoryRecord[];
  /** The statuses its tasks are grouped by, in board order. Absent: the defaults. */
  statuses?: MemoryStatusColumn[];
  /** True when the sprint has more tasks than MEMORY_SPRINT_LIMITS.sprintTasksMax. */
  tasksTruncated: boolean;
}

export interface MemorySprintCreateInput {
  /** Omit (or null) for a workspace sprint. */
  projectId?: string | null;
  name: string;
  slug?: string;
  goal?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  position?: number;
  reason?: string;
}

export interface MemorySprintPatch {
  name?: string;
  slug?: string;
  goal?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  position?: number;
}

export interface MemorySprintCompleteInput {
  sprintId: string;
  unfinishedTo?: 'backlog' | 'next_sprint';
  nextSprintId?: string;
  nextSprintName?: string;
  startNext?: boolean;
  dryRun?: boolean;
  reason?: string;
}

export interface MemorySprintCompletionPreview {
  sprint: MemorySprintWithCounts;
  unfinishedTasks: MemoryRecord[];
  /** Planned sprints of the same project, in position order; the first after this one is the default. */
  candidateNextSprints: MemorySprint[];
  /** The planned sprint `next_sprint` would use when no id is given, if any. */
  defaultNextSprintId: string | null;
}

export type MemorySprintCompleteResult =
  | { completed: false; preview: MemorySprintCompletionPreview }
  | {
      completed: true;
      sprint: MemorySprint;
      stats: MemorySprintCompletionStats;
      nextSprint: MemorySprint | null;
      movedTaskIds: string[];
    };

export interface MemorySprintAssignResult {
  sprint: MemorySprint | null;
  moved: MemoryRecord[];
  /** Tasks already where they were asked to go. */
  unchangedIds: string[];
}

export interface MemorySprintArchiveResult {
  sprint: MemorySprint;
  movedTaskIds: string[];
}

export interface MemorySprintMergeInput {
  sourceSprintIds: string[];
  targetSprintId: string;
  reason?: string;
}

export interface MemorySprintMergeResult {
  sprint: MemorySprint;
  /**
   * The sources after the merge: planned and active sources are archived with
   * their tasks moved; completed sources keep their tasks and are marked merged.
   */
  sources: MemorySprint[];
  movedTaskIds: string[];
}

/** A board: which sprint, which tasks, grouped by status. */
export interface MemoryBoardInput {
  sprintId?: string;
  /** active, current, next or a sprint slug. A slug or alias with projectId looks in that project first. */
  sprint?: string;
  /** Only tasks of this project. */
  projectId?: string;
}

export interface MemoryBoardTask {
  task: MemoryRecord;
  project: { id: string; title: string; key: string | null; ref: string | null } | null;
}

export interface MemoryBoard {
  sprint: MemorySprintWithCounts;
  /**
   * Task statuses in board order, each with its tasks. A project's board has
   * that project's statuses. A workspace sprint has the defaults, then the
   * statuses of the projects in it. `archived` is last.
   */
  columns: Array<MemoryStatusColumn & { tasks: MemoryBoardTask[] }>;
  tasksTruncated: boolean;
}

// --------------------------------------------------------- Knowledge Hubs

/**
 * A Knowledge Hub: a record (normally a note) the workspace added as an entry
 * point to what it knows. A workspace can have several. The hub links out to
 * projects, messaging, personas and docs with ordinary `related_to` links.
 * One row per (workspaceId, recordId).
 */
export interface MemoryHub {
  workspaceId: string;
  recordId: string;
  /** Optional short name, unique among the workspace's hubs. */
  slug: string | null;
  /** Hubs list by this, lowest first, then by when they were added. */
  displayOrder: number;
  addedAt: Date;
  addedByAgentConnectionId: string | null;
  addedByUserId?: string | null;
  addedByName: string;
}

export interface MemoryHubAddInput {
  /** The record: a uuid, a ref (DEV-12, #12) or a number. */
  id: string;
  /** Omit to keep the current slug; null clears it. */
  slug?: string | null;
  /** Omit to keep the current order; a new hub goes last. */
  displayOrder?: number;
}

export interface MemoryHubRemoveInput {
  id: string;
}

/** A hub with its record, as reads return it. */
export interface MemoryHubEntry {
  hub: MemoryHub;
  record: MemoryRecord;
}

export interface MemoryHubAddResult extends MemoryHubEntry {
  /** False when the record was already a hub and only its slug or order changed. */
  created: boolean;
}

export interface MemoryHubRemoveResult extends MemoryHubEntry {
  removed: true;
}

export interface MemoryHubListOptions {
  /** Also list hubs whose record is archived. Default false. */
  includeArchived?: boolean;
}

export interface MemoryHubIndexOptions {
  /** Also list archived pages, and take an archived hub. Default false. */
  includeArchived?: boolean;
}

/**
 * A record's active links. `related_to` has no direction, so it counts in both
 * `inbound` and `outbound` (as `getRecord` lists it) and once in `total`.
 */
export interface MemoryHubIndexLinkCounts {
  inbound: number;
  outbound: number;
  total: number;
}

/** One Knowledge page in a hub's index. */
export interface MemoryHubIndexEntry {
  id: string;
  ref: string | null;
  type: MemoryRecordType;
  title: string;
  status: string;
  tags: string[];
  /** The start of the body as plain text. */
  excerpt: string;
  /** Web link, or null when the store has no web base URL. */
  url: string | null;
  updatedAt: Date;
  archived: boolean;
  /** The page is itself a Knowledge Hub. */
  isCompanyHub: boolean;
  /** Links to archived records count only with `includeArchived`. */
  links: MemoryHubIndexLinkCounts;
}

export interface MemoryHubIndexTopic {
  /** A tag, or null for the pages without one. */
  topic: string | null;
  count: number;
  pages: MemoryHubIndexEntry[];
}

/** The Knowledge pages linked to one hub, grouped by type and by topic. */
export interface MemoryHubIndex {
  hub: MemoryHub;
  record: MemoryRecord;
  /** The hub's own links. */
  links: MemoryHubIndexLinkCounts;
  totals: {
    /** Knowledge pages linked to the hub. */
    pages: number;
    /** Distinct tags on them. */
    topics: number;
    untagged: number;
    /** Linked records left out because they are in the project space. */
    otherLinked: number;
  };
  /** Types with at least one page. Pages by title. */
  byType: Array<{ type: MemoryRecordType; count: number; pages: MemoryHubIndexEntry[] }>;
  /** Topics by name, untagged pages last. A page is under each of its tags. */
  byTopic: MemoryHubIndexTopic[];
  /** When a page was last updated, or null when there are none. */
  updatedAt: Date | null;
  /** There are more pages than the index lists. Counts and totals still cover them. */
  truncated: boolean;
}

// ------------------------------------------------------------------ graph

/** A record as graph reads and lint findings name it: no body. */
export interface MemoryGraphRecord {
  id: string;
  ref: string | null;
  type: MemoryRecordType;
  title: string;
  status: string;
  archived: boolean;
  isCompanyHub: boolean;
  space: MemorySpace;
  /** Web link, or null when the store has no web base URL. */
  url: string | null;
}

export interface MemoryGraphReadOptions {
  /** Also follow and return archived records. Default false. The record asked for is always returned. */
  includeArchived?: boolean;
  /** Only links of these types. Default: every type. */
  linkTypes?: MemoryLinkType[];
}

export interface MemoryBacklinksOptions extends MemoryGraphReadOptions {
  /** Also return links that were removed. Default false. */
  includeRemoved?: boolean;
}

export interface MemoryBacklink {
  linkId: string;
  reason: string | null;
  createdAt: Date;
  createdByName: string;
  /** Set only on a removed link. */
  removedAt: Date | null;
  /** The record the link comes from. */
  from: MemoryGraphRecord;
  /**
   * `mentions` only: the first body line with the wikilink, from 1. null when
   * the body no longer names the record that way (it was renamed since).
   */
  mention?: { line: number; text: string } | null;
}

/** Incoming links of one record, grouped by link type. `related_to` has no direction, so all count. */
export interface MemoryBacklinks {
  record: MemoryGraphRecord;
  total: number;
  /** Link types with at least one link, in `MEMORY_LINK_TYPES` order. Links oldest first. */
  groups: Array<{
    linkType: MemoryLinkType;
    label: MemoryLinkLabel;
    count: number;
    links: MemoryBacklink[];
  }>;
  /** There are more links than listed (`MEMORY_GRAPH_LIMITS.backlinksMax`). Counts cover them all. */
  truncated: boolean;
}

export const MEMORY_GRAPH_LIMITS = {
  depthDefault: 1,
  depthMax: 3,
  pathDepthMax: 4,
  /** Nodes in one graph read, the start record included. */
  nodesMax: 200,
  edgesMax: 1_000,
  backlinksMax: 500,
} as const;

export interface MemoryGraphOptions extends MemoryBacklinksOptions {
  /** How many links away to go, 1 to 3. Default 1. */
  depth?: number;
  /** Only records of these types; the read does not pass through others. */
  types?: MemoryRecordType[];
  /** At most this many nodes, up to 200 (the default). */
  limit?: number;
}

export interface MemoryGraphNode extends MemoryGraphRecord {
  /** Links from the start record: 0 for itself. */
  depth: number;
}

export interface MemoryGraphEdge {
  id: string;
  from: string;
  to: string;
  linkType: MemoryLinkType;
  reason: string | null;
  removed: boolean;
}

/** The records around one record, and every matching link between them. */
export interface MemoryGraph {
  rootId: string;
  depth: number;
  /** The start record first, then nearest first. */
  nodes: MemoryGraphNode[];
  edges: MemoryGraphEdge[];
  /** Records or links were left out because of a cap. */
  truncated: boolean;
}

export interface MemoryPathOptions extends MemoryGraphReadOptions {
  /** The longest path to look for, 1 to 4 (the default). */
  depth?: number;
}

/** A shortest path between two records, following links in either direction. */
export interface MemoryPath {
  found: boolean;
  /** Links on the path, or null when there is none within the depth. */
  length: number | null;
  /** From the first record to the last. Empty when there is no path. */
  nodes: MemoryGraphNode[];
  /** One link between each pair of neighbours, in path order. */
  edges: MemoryGraphEdge[];
}

// ------------------------------------------------------------------- lint

export const MEMORY_LINT_KINDS = [
  'superseded_active',
  'superseded_linked',
  'broken_link',
  'broken_citation',
  'orphan_page',
  'empty_page',
  'stale_page',
] as const;
export type MemoryLintKind = (typeof MEMORY_LINT_KINDS)[number];

/** Most serious first. */
export const MEMORY_LINT_SEVERITIES = ['error', 'warning', 'info'] as const;
export type MemoryLintSeverity = (typeof MEMORY_LINT_SEVERITIES)[number];

export const MEMORY_LINT_LIMITS = {
  staleDaysDefault: 180,
  staleDaysMax: 3_650,
  findingsDefault: 200,
  findingsMax: 500,
} as const;

export interface MemoryLintOptions {
  /** Check only this record (normally a Knowledge Hub) and the records linked to it. */
  id?: string;
  /** Days without an update before a Knowledge page is stale. Default 180. */
  staleDays?: number;
  /** At most this many findings, up to 500. Default 200. Counts cover them all. */
  limit?: number;
}

export interface MemoryLintFinding {
  kind: MemoryLintKind;
  severity: MemoryLintSeverity;
  /** The record to fix. */
  record: MemoryGraphRecord;
  /** What is wrong and how to fix it, in one or two sentences. */
  detail: string;
  /** `broken_link` only: the wikilink. */
  link?: MemoryUnresolvedLink;
  /** `broken_citation` only: the archived File. */
  file?: Pick<WorkspaceFile, 'id' | 'filename' | 'title'>;
  /** The other record involved, for example the decision that supersedes this one. */
  related?: MemoryGraphRecord;
}

export interface MemoryLintReport {
  /** One sentence for a person or an Agent. */
  summary: string;
  checked: { records: number; knowledgePages: number };
  staleDays: number;
  total: number;
  /** Every kind, zero included. */
  counts: Record<MemoryLintKind, number>;
  /** Most serious first. */
  findings: MemoryLintFinding[];
  truncated: boolean;
}

// ------------------------------------------------------------------ batch

/** Write actions a batch can run. */
export const MEMORY_BATCH_ACTIONS = [
  'create',
  'update',
  'archive',
  'unarchive',
  'link',
  'unlink',
  'sprint_create',
  'sprint_update',
  'sprint_start',
  'sprint_assign',
  'sprint_complete',
  'sprint_archive',
  'sprint_merge',
  'add_company_hub',
  'remove_company_hub',
] as const;
export type MemoryBatchAction = (typeof MEMORY_BATCH_ACTIONS)[number];

/**
 * One operation of a batch. Any id in it may be `@<client_ref>` of an earlier
 * operation, which the store swaps for that operation's id when it runs.
 */
export type MemoryBatchOperation = { clientRef?: string } & (
  | {
      action: 'create' | 'update' | 'archive' | 'unarchive' | 'link' | 'unlink';
      change: MemoryChange;
    }
  | { action: 'sprint_create'; input: MemorySprintCreateInput }
  | {
      action: 'sprint_update';
      input: {
        sprintId: string;
        expectedRevision: number;
        reason: string;
        patch: MemorySprintPatch;
      };
    }
  | { action: 'sprint_start'; input: { sprintId: string; reason?: string } }
  | {
      action: 'sprint_assign';
      input: { taskIds: string[]; sprintId?: string | null; backlog?: boolean; reason?: string };
    }
  | { action: 'sprint_complete'; input: MemorySprintCompleteInput }
  | { action: 'sprint_archive'; input: { sprintId: string; reason: string } }
  | { action: 'sprint_merge'; input: MemorySprintMergeInput }
  | { action: 'add_company_hub'; input: MemoryHubAddInput }
  | { action: 'remove_company_hub'; input: MemoryHubRemoveInput }
);

export interface MemoryBatchInput {
  operations: MemoryBatchOperation[];
  /** Default true: all operations commit together or none do. */
  atomic?: boolean;
}

export type MemoryBatchOperationResult =
  | CommitResult
  | MemorySprint
  | MemorySprintAssignResult
  | MemorySprintCompleteResult
  | MemorySprintArchiveResult
  | MemorySprintMergeResult
  | MemoryHubAddResult
  | MemoryHubRemoveResult;

export type MemoryBatchItem =
  | { index: number; action: MemoryBatchAction; ok: true; result: MemoryBatchOperationResult }
  | { index: number; action: MemoryBatchAction; ok: false; error: MemoryError };

export interface MemoryBatchResult {
  atomic: boolean;
  results: MemoryBatchItem[];
  /** client_ref to the id (and ref, for records) it stands for. */
  clientRefs: Record<string, { id: string; ref: string | null }>;
}
