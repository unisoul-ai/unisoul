/**
 * The `memory` and `memory_write` Agent tools, independent of any transport.
 * A server lists `memoryToolDefinitions()` and answers calls with
 * `callMemoryTool()`; the result is a plain JSON payload or a typed error.
 */
import type { MemoryStore } from './store.js';
import { sprintPatchFromArgs } from './sprints.js';
import {
  MEMORY_LIMITS,
  MEMORY_LINK_TYPES,
  MEMORY_RECORD_TYPES,
  MEMORY_SPRINT_LIMITS,
  MEMORY_TASK_PRIORITIES,
  MemoryError,
  isMemoryError,
  type CommitResult,
  type MemoryActor,
  type MemoryChange,
  type MemoryErrorCode,
  type MemoryRecord,
  type MemoryRecordType,
  type MemoryWriteContext,
} from './types.js';
import {
  MEMORY_ALL_STATUSES,
  completionPreviewView,
  historyPageView,
  linkView,
  memoryRecordView,
  optionalBoolean,
  optionalNumber,
  optionalString,
  searchItemView,
  searchOptions,
  sprintDetailView,
  sprintView,
  sprintWithCountsView,
  storedLinkView,
} from './views.js';

export const MEMORY_TOOL = 'memory';
export const MEMORY_WRITE_TOOL = 'memory_write';

export type MemoryToolKind = 'read' | 'write';

/** Arguments each action accepts, at the tool boundary (snake_case). */
export const MEMORY_READ_ACTION_ARGS: Readonly<Record<string, readonly string[]>> = {
  search: [
    'query',
    'type',
    'status',
    'priority',
    'tag',
    'project_id',
    'assignee',
    'area',
    'updated_since',
    'sprint_id',
    'sprint',
    'include_archived',
    'limit',
    'cursor',
  ],
  get: ['id'],
  history: ['id', 'limit', 'before_revision'],
  sprints: ['project_id', 'include_archived'],
  sprint: ['sprint_id', 'project_id', 'slug'],
};

export const MEMORY_WRITE_ACTION_ARGS: Readonly<Record<string, readonly string[]>> = {
  create: ['type', 'title', 'body', 'tags', 'status', 'fields', 'parent_project_id', 'sprint_id'],
  update: ['id', 'expected_revision', 'reason', 'patch', 'sprint_id', 'backlog'],
  archive: ['id', 'reason', 'expected_revision'],
  unarchive: ['id', 'reason', 'expected_revision'],
  link: ['from_id', 'to_id', 'link_type', 'reason', 'replace_parent'],
  unlink: ['from_id', 'to_id', 'link_type', 'reason'],
  sprint_create: [
    'project_id',
    'name',
    'slug',
    'goal',
    'starts_on',
    'ends_on',
    'position',
    'reason',
  ],
  sprint_update: ['sprint_id', 'expected_revision', 'reason', 'patch'],
  sprint_start: ['sprint_id', 'reason'],
  sprint_complete: [
    'sprint_id',
    'unfinished_to',
    'next_sprint_id',
    'next_sprint_name',
    'start_next',
    'dry_run',
    'reason',
  ],
  sprint_assign: ['task_ids', 'sprint_id', 'backlog', 'reason'],
  sprint_archive: ['sprint_id', 'reason'],
};

const ID_SCHEMA = { type: 'string', description: 'Record id (uuid).' };
const REASON_SCHEMA = { type: 'string', maxLength: MEMORY_LIMITS.reasonMax };

export interface MemoryToolNames {
  read: string;
  write: string;
}

/** Tool names with an optional prefix, for servers that namespace their tools. */
export function memoryToolNames(prefix = ''): MemoryToolNames {
  return { read: `${prefix}${MEMORY_TOOL}`, write: `${prefix}${MEMORY_WRITE_TOOL}` };
}

function readDescription(names: MemoryToolNames): string {
  return [
    'Read shared memory: projects, tasks, notes and decisions every Agent using this memory can see.',
    'Call it at session start and before planning or reporting, to find the project or task you are working on.',
    'action=search: a blank query lists newest-updated first; filters type, status, priority, assignee and area (tasks only; assignee and area match case-insensitively), tag, project_id (records the project contains), updated_since (YYYY-MM-DD or an ISO 8601 datetime with Z or an offset; edits, archive and unarchive count as updates, links do not); archived records are hidden unless include_archived, or status=archived. Results carry a body excerpt; use get for the full body.',
    'action=get: a record with its links and current revision.',
    'action=history: revisions newest first, with which Agent made each change and when.',
    "Sprints group a project's tasks (planned, active, completed); tasks with no sprint are the backlog. Phases and sprints are sprints, not tags.",
    `action=sprints: a project's sprints with task counts by status (project_id). action=sprint: one sprint with its tasks by status (sprint_id, or project_id + slug). search takes sprint_id, or sprint=backlog|active|<slug> (a slug needs project_id). Write with ${names.write}.`,
  ].join(' ');
}

function writeDescription(names: MemoryToolNames): string {
  return [
    'Write shared memory. Every write records which Agent made it and when. Nothing is deleted, only archived (unarchive restores).',
    'Write without being asked when a task makes progress (update its status), when a durable decision is made (create type=decision), and when you leave a handoff note.',
    'create: pass parent_project_id to put a new task, note or decision inside a project in the same write.',
    `update needs expected_revision (the current revision from ${names.read} get) and a reason.`,
    'On update, rewrite the body so it reads as the current truth: fix or remove stale lines, keep what is still valid, state remaining work explicitly; old text stays in revision history, so do not append contradictions or keep struck-through history in the body.',
    'Links: contains = project to task/note/decision, one parent (replace_parent moves it); depends_on = task to task, no cycles; related_to = any to any, symmetric.',
    'Sprints (phases are sprints, not tags): sprint_create (planned) -> sprint_start (one active per project) -> sprint_complete. sprint_assign moves up to 50 tasks into a sprint of their project or to the backlog (backlog: true). Task create takes sprint_id with parent_project_id; task update takes sprint_id or backlog: true.',
    'sprint_complete: without unfinished_to while tasks are unfinished, or with dry_run, it only returns a preview; unfinished_to=backlog|next_sprint (next_sprint_id, else the next planned sprint, else next_sprint_name creates one); start_next starts that sprint. Task statuses never change. Completed sprints are read-only; only planned sprints can be archived.',
    'Never store secrets or credentials; writes that contain one are refused.',
  ].join(' ');
}

const MEMORY_READ_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: Object.keys(MEMORY_READ_ACTION_ARGS) },
    query: { type: 'string', maxLength: MEMORY_LIMITS.queryMax },
    type: { type: 'string', enum: [...MEMORY_RECORD_TYPES] },
    status: { type: 'string', enum: [...MEMORY_ALL_STATUSES] },
    priority: { type: 'string', enum: [...MEMORY_TASK_PRIORITIES] },
    tag: { type: 'string' },
    project_id: ID_SCHEMA,
    assignee: {
      type: 'string',
      maxLength: MEMORY_LIMITS.assigneeMax,
      description: 'Tasks assigned to this name (case-insensitive).',
    },
    area: {
      type: 'string',
      maxLength: MEMORY_LIMITS.areaMax,
      description: 'Tasks in this area (case-insensitive).',
    },
    updated_since: {
      type: 'string',
      description:
        'Records updated at or after this time: YYYY-MM-DD (00:00 UTC) or an ISO 8601 datetime with Z or an offset, e.g. 2026-12-11T09:30:00Z.',
    },
    include_archived: { type: 'boolean', default: false },
    sprint_id: { type: 'string', description: 'Sprint id (uuid).' },
    sprint: {
      type: 'string',
      description:
        'search: backlog (tasks with no sprint), active (tasks in an active sprint) or a sprint slug (needs project_id).',
    },
    slug: { type: 'string', description: 'sprint: the sprint slug within project_id.' },
    limit: { type: 'integer', minimum: 1, maximum: MEMORY_LIMITS.searchLimitMax },
    cursor: { type: 'string', description: 'next_cursor from the previous search page.' },
    id: ID_SCHEMA,
    before_revision: { type: 'integer', minimum: 1 },
  },
  required: ['action'],
  additionalProperties: false,
};

const MEMORY_WRITE_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: Object.keys(MEMORY_WRITE_ACTION_ARGS) },
    type: { type: 'string', enum: [...MEMORY_RECORD_TYPES] },
    title: { type: 'string', maxLength: MEMORY_LIMITS.titleMax },
    body: { type: 'string', description: 'Markdown.' },
    tags: { type: 'array', items: { type: 'string' }, maxItems: MEMORY_LIMITS.tagsMax },
    status: { type: 'string', enum: [...MEMORY_ALL_STATUSES] },
    fields: {
      type: 'object',
      description:
        'task: priority (urgent|high|medium|low), area, assignee, due (YYYY-MM-DD), order. decision: decided_on (YYYY-MM-DD).',
    },
    parent_project_id: {
      type: 'string',
      description:
        'create only: project id (uuid) to contain the new task, note or decision. The record and its contains link are written together or not at all.',
    },
    id: ID_SCHEMA,
    expected_revision: { type: 'integer', minimum: 1 },
    reason: REASON_SCHEMA,
    patch: {
      type: 'object',
      description:
        'update: title, body, tags, status, fields. sprint_update: name, slug, goal, starts_on, ends_on, position (null clears goal and dates).',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        status: { type: 'string' },
        fields: { type: 'object', description: 'null clears a field.' },
        name: { type: 'string' },
        slug: { type: 'string' },
        goal: { type: ['string', 'null'] },
        starts_on: { type: ['string', 'null'] },
        ends_on: { type: ['string', 'null'] },
        position: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
    from_id: ID_SCHEMA,
    to_id: ID_SCHEMA,
    link_type: { type: 'string', enum: [...MEMORY_LINK_TYPES] },
    replace_parent: { type: 'boolean' },
    project_id: { type: 'string', description: 'sprint_create: the project (uuid).' },
    sprint_id: {
      type: 'string',
      description: 'Sprint id (uuid). On task create/update, moves the task into that sprint.',
    },
    backlog: {
      type: 'boolean',
      description: 'true moves the task(s) to the backlog (no sprint).',
    },
    name: { type: 'string', maxLength: MEMORY_SPRINT_LIMITS.nameMax },
    slug: { type: 'string', description: 'Lowercase, hyphens. Derived from name when omitted.' },
    goal: { type: 'string', maxLength: MEMORY_SPRINT_LIMITS.goalMax },
    starts_on: { type: 'string', description: 'YYYY-MM-DD' },
    ends_on: { type: 'string', description: 'YYYY-MM-DD, on or after starts_on.' },
    position: { type: 'integer', minimum: 0 },
    task_ids: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      maxItems: MEMORY_SPRINT_LIMITS.assignMax,
    },
    unfinished_to: { type: 'string', enum: ['backlog', 'next_sprint'] },
    next_sprint_id: { type: 'string' },
    next_sprint_name: { type: 'string', maxLength: MEMORY_SPRINT_LIMITS.nameMax },
    start_next: { type: 'boolean' },
    dry_run: { type: 'boolean' },
  },
  required: ['action'],
  additionalProperties: false,
};

export interface MemoryToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface MemoryToolDefinition {
  name: string;
  kind: MemoryToolKind;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: MemoryToolAnnotations;
}

/** The two tool definitions in MCP shape (name, description, inputSchema, annotations). */
export function memoryToolDefinitions(options: { prefix?: string } = {}): MemoryToolDefinition[] {
  const names = memoryToolNames(options.prefix);
  return [
    {
      name: names.read,
      kind: 'read',
      description: readDescription(names),
      inputSchema: MEMORY_READ_SCHEMA,
      annotations: {
        title: 'Shared memory',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: names.write,
      kind: 'write',
      description: writeDescription(names),
      inputSchema: MEMORY_WRITE_SCHEMA,
      annotations: {
        title: 'Write shared memory',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
  ];
}

/** A tool failure the Agent can read and correct from. */
export interface MemoryToolErrorBody {
  /** A MemoryErrorCode, or `invalid_params` / `unknown_field` for a malformed call. */
  code: MemoryErrorCode | 'invalid_params' | 'unknown_field';
  message: string;
  details: Record<string, unknown>;
}

export type MemoryToolResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; error: MemoryToolErrorBody };

export interface MemoryToolContext extends MemoryWriteContext {
  /** The actor recorded on writes. Defaults to the store's default actor. */
  actor?: MemoryActor;
  /** Tool names used in messages that point at the other tool. Defaults to unprefixed. */
  names?: MemoryToolNames;
}

/** Error details safe for the Agent, with a current record in tool shape. */
function errorDetails(error: MemoryError): Record<string, unknown> {
  const details: Record<string, unknown> = { ...error.details };
  const current = details.currentRecord as MemoryRecord | undefined;
  if (current && typeof current === 'object' && current.updatedAt instanceof Date) {
    details.currentRecord = memoryRecordView(current);
  }
  return details;
}

function errorMessage(error: MemoryError, names: MemoryToolNames): string {
  if (error.code === 'revision_conflict') {
    return `${error.message} Re-read it with ${names.read} get and retry with the current revision.`;
  }
  return error.message;
}

/** The error body for a MemoryError, for servers that call the store themselves. */
export function memoryErrorBody(
  error: MemoryError,
  names: MemoryToolNames = memoryToolNames(),
): MemoryToolErrorBody {
  return { code: error.code, message: errorMessage(error, names), details: errorDetails(error) };
}

function checkArguments(
  tool: string,
  action: string,
  args: Record<string, unknown>,
  table: Readonly<Record<string, readonly string[]>>,
): string | null {
  const allowed = new Set(['action', ...table[action]!]);
  const unknown = Object.keys(args)
    .filter((key) => !allowed.has(key))
    .sort();
  if (unknown.length === 0) {
    return null;
  }
  const otherActions = unknown.flatMap((key) =>
    Object.entries(table)
      .filter(([name, keys]) => name !== action && keys.includes(key))
      .map(([name]) => `${key} belongs to action=${name}`),
  );
  const hint = otherActions.length > 0 ? ` (${[...new Set(otherActions)].join('; ')})` : '';
  return `${tool} action=${action} does not take ${unknown.join(', ')}${hint}. Valid arguments: ${[...allowed].join(', ')}.`;
}

function invalidArg(field: string, message: string): MemoryError {
  return new MemoryError('validation_failed', message, { field });
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = optionalString(args, key);
  if (value === undefined) {
    throw invalidArg(key, `${key} is required.`);
  }
  return value;
}

function commitView(action: string, result: CommitResult): Record<string, unknown> {
  return {
    action,
    revision: result.revision,
    record: memoryRecordView(result.record),
    ...(result.link ? { link: storedLinkView(result.link) } : {}),
    ...(result.replacedLink ? { replaced_link: storedLinkView(result.replacedLink) } : {}),
  };
}

async function runRead(
  store: MemoryStore,
  action: string,
  args: Record<string, unknown>,
  context: MemoryToolContext,
): Promise<Record<string, unknown>> {
  const scope =
    context.workspaceId === undefined ? undefined : { workspaceId: context.workspaceId };
  switch (action) {
    case 'search': {
      const result = await store.search(await searchOptions(store, args, scope), scope);
      return {
        action,
        items: result.items.map((hit) =>
          searchItemView(
            hit.record,
            hit.rank,
            hit.record.type === 'task' ? (hit.sprint ?? null) : undefined,
          ),
        ),
        next_cursor: result.nextCursor,
      };
    }
    case 'get': {
      const found = await store.getRecord(args.id as string, scope);
      return {
        action,
        record: memoryRecordView(found.record),
        links_out: found.linksOut.map(linkView),
        links_in: found.linksIn.map(linkView),
      };
    }
    case 'history': {
      const limit = optionalNumber(args, 'limit');
      const before = optionalNumber(args, 'before_revision');
      const revisions = await store.getHistory(
        args.id as string,
        {
          ...(limit !== undefined ? { limit } : {}),
          ...(before !== undefined ? { beforeRevision: before } : {}),
        },
        scope,
      );
      return { action, ...historyPageView(revisions, limit) };
    }
    case 'sprints': {
      const sprints = await store.listSprints(
        requiredString(args, 'project_id'),
        { includeArchived: optionalBoolean(args, 'include_archived') ?? false },
        scope,
      );
      return {
        action,
        project_id: args.project_id,
        active_sprint_id: sprints.find((s) => s.status === 'active' && !s.archivedAt)?.id ?? null,
        sprints: sprints.map(sprintWithCountsView),
      };
    }
    default: {
      const sprintId = optionalString(args, 'sprint_id');
      const projectId = optionalString(args, 'project_id');
      const slug = optionalString(args, 'slug');
      if (sprintId !== undefined && (projectId !== undefined || slug !== undefined)) {
        throw invalidArg('sprint_id', 'Pass sprint_id, or project_id and slug, not both.');
      }
      if (sprintId === undefined && (projectId === undefined || slug === undefined)) {
        throw invalidArg('sprint_id', 'Pass sprint_id, or project_id and slug.');
      }
      const detail = await store.getSprint(
        sprintId !== undefined ? { sprintId } : { projectId: projectId!, slug: slug! },
        scope,
      );
      return { action, ...sprintDetailView(detail) };
    }
  }
}

async function runSprintWrite(
  store: MemoryStore,
  action: string,
  args: Record<string, unknown>,
  context: MemoryWriteContext,
): Promise<Record<string, unknown>> {
  switch (action) {
    case 'sprint_create': {
      const sprint = await store.createSprint(
        {
          projectId: requiredString(args, 'project_id'),
          name: requiredString(args, 'name'),
          ...(args.slug !== undefined ? { slug: args.slug as string } : {}),
          ...(args.goal !== undefined ? { goal: args.goal as string } : {}),
          ...(args.starts_on !== undefined ? { startsOn: args.starts_on as string } : {}),
          ...(args.ends_on !== undefined ? { endsOn: args.ends_on as string } : {}),
          ...(args.position !== undefined ? { position: args.position as number } : {}),
          ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        },
        context,
      );
      return { action, sprint: sprintView(sprint) };
    }
    case 'sprint_update': {
      const sprint = await store.updateSprint(
        {
          sprintId: requiredString(args, 'sprint_id'),
          expectedRevision: args.expected_revision as number,
          reason: args.reason as string,
          patch: sprintPatchFromArgs(args.patch),
        },
        context,
      );
      return { action, sprint: sprintView(sprint) };
    }
    case 'sprint_start': {
      const sprint = await store.startSprint(
        { sprintId: requiredString(args, 'sprint_id'), reason: args.reason as string },
        context,
      );
      return { action, sprint: sprintView(sprint) };
    }
    case 'sprint_assign': {
      const sprintId = optionalString(args, 'sprint_id');
      const backlog = optionalBoolean(args, 'backlog');
      const result = await store.assignSprint(
        {
          taskIds: args.task_ids as string[],
          ...(sprintId !== undefined ? { sprintId } : {}),
          ...(backlog !== undefined ? { backlog } : {}),
          reason: args.reason as string,
        },
        context,
      );
      return {
        action,
        sprint: result.sprint ? sprintView(result.sprint) : null,
        moved: result.moved.map((record) => ({
          id: record.id,
          title: record.title,
          revision: record.revision,
          sprint_id: record.sprintId ?? null,
        })),
        unchanged_ids: result.unchangedIds,
      };
    }
    case 'sprint_complete': {
      const unfinishedTo = optionalString(args, 'unfinished_to');
      const result = await store.completeSprint(
        {
          sprintId: requiredString(args, 'sprint_id'),
          ...(unfinishedTo !== undefined
            ? { unfinishedTo: unfinishedTo as 'backlog' | 'next_sprint' }
            : {}),
          ...(args.next_sprint_id !== undefined
            ? { nextSprintId: args.next_sprint_id as string }
            : {}),
          ...(args.next_sprint_name !== undefined
            ? { nextSprintName: args.next_sprint_name as string }
            : {}),
          ...(args.start_next !== undefined ? { startNext: args.start_next as boolean } : {}),
          ...(args.dry_run !== undefined ? { dryRun: args.dry_run as boolean } : {}),
          ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        },
        context,
      );
      if (!result.completed) {
        return {
          action,
          completed: false,
          message:
            'Nothing changed. Unfinished tasks need a destination: call again with unfinished_to=backlog or unfinished_to=next_sprint (dry_run=false).',
          preview: completionPreviewView(result.preview),
        };
      }
      return {
        action,
        completed: true,
        sprint: sprintView(result.sprint),
        completion_stats: result.stats,
        next_sprint: result.nextSprint ? sprintView(result.nextSprint) : null,
        moved_task_ids: result.movedTaskIds,
      };
    }
    default: {
      const result = await store.archiveSprint(
        { sprintId: requiredString(args, 'sprint_id'), reason: args.reason as string },
        context,
      );
      return { action, sprint: sprintView(result.sprint), moved_task_ids: result.movedTaskIds };
    }
  }
}

/** A memory_write call's record change, from snake_case arguments. */
export function memoryChangeFromArgs(action: string, args: Record<string, unknown>): MemoryChange {
  switch (action) {
    case 'create':
      return {
        kind: 'create',
        type: args.type as MemoryRecordType,
        title: args.title as string,
        ...(args.body !== undefined ? { body: args.body as string } : {}),
        ...(args.tags !== undefined ? { tags: args.tags as string[] } : {}),
        ...(args.status !== undefined ? { status: args.status as string } : {}),
        ...(args.fields !== undefined ? { fields: args.fields as Record<string, unknown> } : {}),
        ...(args.parent_project_id !== undefined
          ? { parentProjectId: args.parent_project_id as string }
          : {}),
        ...(args.sprint_id !== undefined ? { sprintId: args.sprint_id as string } : {}),
      };
    case 'update': {
      const sprintId = optionalString(args, 'sprint_id');
      const backlog = optionalBoolean(args, 'backlog');
      if (backlog === false) {
        throw invalidArg('backlog', 'backlog only takes true (move the task to the backlog).');
      }
      if (sprintId !== undefined && backlog) {
        throw invalidArg('sprint_id', 'Pass sprint_id or backlog: true, not both.');
      }
      return {
        kind: 'update',
        id: args.id as string,
        expectedRevision: args.expected_revision as number,
        reason: args.reason as string,
        patch: args.patch as never,
        ...(sprintId !== undefined ? { sprintId } : backlog ? { sprintId: null } : {}),
      };
    }
    case 'archive':
    case 'unarchive':
      return {
        kind: action,
        id: args.id as string,
        reason: args.reason as string,
        ...(args.expected_revision !== undefined
          ? { expectedRevision: args.expected_revision as number }
          : {}),
      };
    case 'link':
      return {
        kind: 'link',
        fromId: args.from_id as string,
        toId: args.to_id as string,
        linkType: args.link_type as never,
        ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        ...(args.replace_parent !== undefined
          ? { replaceParent: args.replace_parent as boolean }
          : {}),
      };
    default:
      return {
        kind: 'unlink',
        fromId: args.from_id as string,
        toId: args.to_id as string,
        linkType: args.link_type as never,
        reason: args.reason as string,
      };
  }
}

/**
 * Answer one `memory` or `memory_write` call. `kind` picks the tool; `args`
 * are the call arguments as the Agent sent them. Expected failures come back
 * as `{ ok: false, error }`; anything else is rethrown for the server to log.
 */
export async function callMemoryTool(
  store: MemoryStore,
  kind: MemoryToolKind,
  rawArgs: unknown,
  context: MemoryToolContext = {},
): Promise<MemoryToolResult> {
  const names = context.names ?? memoryToolNames();
  const tool = kind === 'read' ? names.read : names.write;
  if (
    rawArgs !== undefined &&
    rawArgs !== null &&
    (typeof rawArgs !== 'object' || Array.isArray(rawArgs))
  ) {
    return {
      ok: false,
      error: { code: 'invalid_params', message: 'arguments must be an object.', details: {} },
    };
  }
  const args = (rawArgs ?? {}) as Record<string, unknown>;
  const table = kind === 'read' ? MEMORY_READ_ACTION_ARGS : MEMORY_WRITE_ACTION_ARGS;
  const action = typeof args.action === 'string' ? args.action : '';
  if (!Object.hasOwn(table, action)) {
    return {
      ok: false,
      error: {
        code: 'invalid_params',
        message: `${tool} action must be one of: ${Object.keys(table).join(', ')}.`,
        details: { field: 'action' },
      },
    };
  }
  const unknown = checkArguments(tool, action, args, table);
  if (unknown) {
    return { ok: false, error: { code: 'unknown_field', message: unknown, details: {} } };
  }
  const writeContext: MemoryWriteContext = {
    ...(context.workspaceId !== undefined ? { workspaceId: context.workspaceId } : {}),
    ...(context.actor ? { actor: context.actor } : {}),
  };
  try {
    if (kind === 'read') {
      return { ok: true, payload: await runRead(store, action, args, context) };
    }
    if (action.startsWith('sprint_')) {
      return { ok: true, payload: await runSprintWrite(store, action, args, writeContext) };
    }
    const result = await store.commitChange({
      ...writeContext,
      change: memoryChangeFromArgs(action, args),
    });
    return { ok: true, payload: commitView(action, result) };
  } catch (error) {
    if (isMemoryError(error)) {
      return { ok: false, error: memoryErrorBody(error, names) };
    }
    throw error;
  }
}
