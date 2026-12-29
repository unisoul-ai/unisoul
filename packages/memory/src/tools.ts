/**
 * The `memory` and `memory_write` Agent tools, independent of any transport.
 * A server lists `memoryToolDefinitions()` and answers calls with
 * `callMemoryTool()`; the result is a plain JSON payload or a typed error.
 */
import { UNLINKED_KNOWLEDGE_HINT, readToolTrigger, writeToolTrigger } from './agent-guidance.js';
import {
  FILE_READ_ACTION_ARGS,
  FILE_READ_SCHEMA_PROPERTIES,
  FILE_WRITE_ACTION_ARGS,
  FILE_WRITE_REQUIRED_ARGS,
  FILE_WRITE_SCHEMA_PROPERTIES,
  fileReadDescription,
  fileWriteDescription,
  runFileRead,
  runFileWrite,
  type FileAccessResolver,
} from './file-tools.js';
import type { ToolImageContent } from './tool-content.js';
import { recordFileView } from './files.js';
import { hasUnlinkedKnowledge, listActiveWork, listKnowledgeHubs } from './hubs.js';
import { backlinksView, graphView, neighboursView, pathView } from './graph.js';
import { hubIndexView } from './hub-index.js';
import { lintReportView } from './lint.js';
import { normalizeNotionMarkup } from './notion.js';
import type { MemoryStore } from './store.js';
import { sprintPatchFromArgs } from './sprints.js';
import { MEMORY_DEFAULT_TASK_STATUS_DEFINITIONS } from './statuses.js';
import {
  MEMORY_BATCH_ACTIONS,
  MEMORY_GRAPH_LIMITS,
  MEMORY_HUB_FILTERS,
  MEMORY_LIMITS,
  MEMORY_NO_PRIORITY,
  MEMORY_DECISION_STATUSES,
  MEMORY_NOTE_STATUSES,
  MEMORY_PROJECT_STATUSES,
  MEMORY_LINK_TYPES,
  MEMORY_LINT_LIMITS,
  MEMORY_MANUAL_LINK_TYPES,
  MEMORY_RECORD_TYPES,
  MEMORY_SPACES,
  MEMORY_SPRINT_LIMITS,
  MEMORY_TASK_PRIORITIES,
  MemoryError,
  isMemoryError,
  type CommitResult,
  type MemoryActor,
  type MemoryBatchAction,
  type MemoryBatchOperation,
  type MemoryBatchOperationResult,
  type MemoryChange,
  type MemoryErrorCode,
  type MemoryGraphOptions,
  type MemoryHubAddResult,
  type MemoryHubRemoveResult,
  type MemoryRecord,
  type MemoryLinkType,
  type MemoryRecordType,
  type MemorySprint,
  type MemorySprintAssignResult,
  type MemorySprintArchiveResult,
  type MemorySprintCompleteResult,
  type MemorySprintMergeResult,
  type MemoryWriteContext,
} from './types.js';
import {
  assigneeOptionView,
  boardView,
  completionPreviewView,
  mergeResultView,
  historyPageView,
  hubView,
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
    'assignee_id',
    'assigned_to_me',
    'sort',
    'hub',
    'space',
  ],
  get: ['id'],
  history: ['id', 'limit', 'before_revision'],
  sprints: ['project_id', 'include_archived', 'scope', 'status'],
  sprint: ['sprint_id', 'project_id', 'slug'],
  board: ['sprint_id', 'sprint', 'project_id'],
  assignees: [],
  hubs: [],
  hub_index: ['id', 'include_archived', 'markdown'],
  backlinks: ['id', 'link_types', 'include_archived', 'include_removed'],
  neighbours: [
    'id',
    'depth',
    'link_types',
    'types',
    'include_archived',
    'include_removed',
    'limit',
  ],
  graph: ['id', 'depth', 'link_types', 'types', 'include_archived', 'include_removed', 'limit'],
  path: ['from_id', 'to_id', 'depth', 'link_types', 'include_archived'],
  lint: ['id', 'stale_days', 'limit'],
};

export const MEMORY_WRITE_ACTION_ARGS: Readonly<Record<string, readonly string[]>> = {
  create: [
    'type',
    'title',
    'body',
    'tags',
    'aliases',
    'status',
    'fields',
    'parent_project_id',
    'sprint_id',
    'key',
    'assignee',
    'body_format',
  ],
  update: [
    'id',
    'expected_revision',
    'reason',
    'patch',
    'sprint_id',
    'backlog',
    'key',
    'assignee',
    'body_format',
  ],
  archive: ['id', 'reason', 'expected_revision'],
  unarchive: ['id', 'reason', 'expected_revision'],
  link: ['from_id', 'to_id', 'link_type', 'reason', 'replace_parent', 'status'],
  unlink: ['from_id', 'to_id', 'link_type', 'reason', 'status'],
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
  sprint_merge: ['source_sprint_ids', 'target_sprint_id', 'reason'],
  add_company_hub: ['id', 'slug', 'display_order'],
  remove_company_hub: ['id'],
  batch: ['operations', 'atomic'],
};

/**
 * Arguments each write action needs. `reason` is required where it records why
 * something changed (update, archive, unarchive, unlink, sprint_update,
 * sprint_complete, sprint_archive); elsewhere it is optional and the stored
 * reason defaults to the action name. sprint_complete with dry_run needs no reason.
 */
export const MEMORY_WRITE_REQUIRED_ARGS: Readonly<Record<string, readonly string[]>> = {
  create: ['type', 'title'],
  update: ['id', 'expected_revision', 'reason'],
  archive: ['id', 'reason'],
  unarchive: ['id', 'reason'],
  link: ['from_id', 'to_id', 'link_type'],
  unlink: ['from_id', 'to_id', 'link_type', 'reason'],
  sprint_create: ['name'],
  sprint_update: ['sprint_id', 'expected_revision', 'reason', 'patch'],
  sprint_start: ['sprint_id'],
  sprint_assign: ['task_ids'],
  sprint_complete: ['sprint_id', 'reason'],
  sprint_archive: ['sprint_id', 'reason'],
  sprint_merge: ['source_sprint_ids', 'target_sprint_id'],
  add_company_hub: ['id'],
  remove_company_hub: ['id'],
  batch: ['operations'],
};

/** Write actions where reason is required. */
export const MEMORY_REASON_REQUIRED_ACTIONS: readonly string[] = Object.entries(
  MEMORY_WRITE_REQUIRED_ARGS,
)
  .filter(([, args]) => args.includes('reason'))
  .map(([action]) => action);

const ID_SCHEMA = {
  type: ['string', 'integer'],
  description:
    'Record id: a uuid, or a ref like DEV-12, #12 or 12. A project also resolves by its key (DEV).',
};
const REASON_SCHEMA = {
  type: 'string',
  maxLength: MEMORY_LIMITS.reasonMax,
  description: `Why you made the change, 1 to ${MEMORY_LIMITS.reasonMax} characters. Required for ${MEMORY_REASON_REQUIRED_ACTIONS.join(', ')} (sprint_complete: not for dry_run). Optional for link, sprint_create, sprint_start, sprint_assign and sprint_merge, where it defaults to the action name.`,
};

export interface MemoryToolNames {
  read: string;
  write: string;
}

/** Tool names with an optional prefix, for servers that namespace their tools. */
export function memoryToolNames(prefix = ''): MemoryToolNames {
  return { read: `${prefix}${MEMORY_TOOL}`, write: `${prefix}${MEMORY_WRITE_TOOL}` };
}

/** The default task statuses a caller can set, for descriptions. */
const TASK_STATUSES_TEXT = MEMORY_DEFAULT_TASK_STATUS_DEFINITIONS.map(({ key }) => key).join(', ');

function readDescription(names: MemoryToolNames): string {
  return [
    readToolTrigger(),
    'It holds projects, tasks, notes, decisions, people, concepts and sources every connected Agent can see.',
    'action=search: a blank query lists newest-updated first; filters type, status, priority, assignee and area (tasks only; assignee and area match case-insensitively), tag, project_id (records the project contains), updated_since (YYYY-MM-DD or an ISO 8601 datetime with Z or an offset; edits, archive and unarchive count as updates, links do not); archived records are hidden unless include_archived, or status=archived. Results carry a body excerpt; use get for the full body.',
    `A task's status is one of ${TASK_STATUSES_TEXT}, archived, or one its project defines in fields.statuses ({key, label, category, tone?}; category is todo, active, waiting or done).`,
    'action=get: a record with its links and current revision.',
    'action=history: revisions newest first, with which Agent made each change and when.',
    "Sprints group a project's tasks (planned, active, completed); tasks with no sprint are the backlog. Phases and sprints are sprints, not tags.",
    'Records have a workspace number and a readable ref: <project key>-<number> inside a project (DEV-12), else #<number>. Any id argument takes a uuid, KEY-n, #n or n, and a project also resolves by its key; a search query that is exactly a ref returns that record first.',
    'Sprints are project sprints, or workspace sprints (no project) that take tasks from any project. Labels: active is Current, the first planned sprint is Next, later planned sprints are Future, completed is Done; filters take current, next and future.',
    `action=sprints: a project's sprints with task counts (project_id); without project_id, workspace sprints; scope=all adds every project's sprints; status filters (planned|active|completed|current|next|future|done). action=sprint: one sprint with its tasks by status (sprint_id, or slug with project_id for a project sprint, without for a workspace sprint). action=board: a sprint's tasks grouped by status with their project ref and title (sprint_id, or sprint=active|current|next|<slug>, default active; project_id filters tasks and is looked in first). search takes sprint_id, or sprint=backlog|active|current|next|future|<slug>.`,
    `search also takes priority=none (tasks with no priority), sort=priority (no priority sorts after low), assignee_id (a linked member or Agent) and assigned_to_me. action=assignees: people and Agents tasks can be assigned to.`,
    `action=hubs: the workspace's Knowledge Hubs (company_hubs, in display order), each with a plain-text excerpt and its directly linked records, plus active_projects and current_sprints; read the hubs before company, product, brand or planning work. get and search items return is_company_hub; search takes hub=exclude|only. action=hub_index: the Knowledge pages linked to one hub (id), grouped by type and by topic (tag), with excerpts and link counts; markdown=true adds it as an index.md. search takes space=knowledge|project: knowledge is hubs, people, concepts and sources, plus notes and decisions outside projects; project is projects, tasks and the notes and decisions in them; get returns space.`,
    `Graph: [[Title]], [[#12]] and [[DEV-12]] in a body are mentions links. action=backlinks: what links to a record (id), by link type, with the line of each mention. action=neighbours: records within depth 1 to ${MEMORY_GRAPH_LIMITS.depthMax} links of id; action=graph adds the links, as {nodes, edges}; both filter by link_types and types and stop at ${MEMORY_GRAPH_LIMITS.nodesMax} records. action=path: a shortest path from from_id to to_id. action=lint: broken wikilinks, orphan, empty and stale Knowledge pages, and superseded decisions still in use; id checks one hub and what it links to. Write with ${names.write}.`,
  ].join(' ');
}

/** Required arguments per write action, as one sentence for the description. */
export function memoryWriteRequiredArgsText(): string {
  return `Required arguments: ${Object.entries(MEMORY_WRITE_REQUIRED_ARGS)
    .map(([action, args]) => `${action}: ${args.join(', ')}`)
    .join(
      '; ',
    )}. reason is optional for link, sprint_create, sprint_start, sprint_assign and sprint_merge, where it defaults to the action name; add_company_hub and remove_company_hub take no reason; sprint_complete with dry_run needs no reason.`;
}

function writeDescription(names: MemoryToolNames): string {
  return [
    "Write the workspace's Knowledge and Projects. Every write records which Agent made it and when. Nothing is deleted, only archived (unarchive restores).",
    writeToolTrigger(),
    'create: pass parent_project_id to put a new record inside a project in the same write.',
    `update needs expected_revision (the current revision from ${names.read} get) and a reason.`,
    'On update, rewrite the body so it reads as the current truth: fix or remove stale lines, keep what is still valid, state remaining work explicitly; old text stays in revision history, so do not append contradictions or keep struck-through history in the body.',
    "Links: contains = project to any other record, one parent (replace_parent moves it); depends_on = task to task, no cycles; related_to = any to any, symmetric; references = any to a source; supersedes = new decision to the old one, no cycles (also set the old one's status to superseded).",
    'Wikilinks: [[Title]], [[#12]], [[DEV-12]] or [[target|label]] in a body become mentions links, kept in step with the body and never linked by hand. Titles match in any case, then aliases (create and patch take aliases, up to 10 other names). unresolved_links in the result lists those that name no record or several: create the page or fix the link.',
    'Knowledge types besides note and decision: person (fields role, org), concept (an idea or term) and source (a document or page; fields url, author, published_on).',
    'Sprints (phases are sprints, not tags): sprint_create (planned) -> sprint_start (one active per project) -> sprint_complete. sprint_assign moves up to 50 tasks into a sprint of their project or to the backlog (backlog: true). Task create takes sprint_id with parent_project_id; task update takes sprint_id or backlog: true.',
    'sprint_complete: without unfinished_to while tasks are unfinished, or with dry_run, it only returns a preview; unfinished_to=backlog|next_sprint (next_sprint_id, else the next planned sprint, else next_sprint_name creates one); start_next starts that sprint. Task statuses never change. Completed sprints are read-only; only planned sprints can be archived.',
    'Projects get a key (DEV) for task refs (DEV-12): create and update take key (2 to 6 letters or digits, starting with a letter), derived from the title when omitted.',
    'Workspace sprints: sprint_create without project_id; a task can join a sprint of its own project or any workspace sprint. sprint_merge folds source_sprint_ids into target_sprint_id: planned sources move their tasks and are archived, completed sources are marked merged, and active sources are refused (complete them first).',
    'Task create and update take assignee: {user_id} (a member), {agent_connection_id, name} (an Agent), text, or null to clear; fields.assignee mirrors the name. A task with no priority has none (fields.priority null clears it).',
    `Task statuses are ${TASK_STATUSES_TEXT}, plus archived through archive only. A project can define its own instead with fields.statuses (each {key, label, category, tone?}); its tasks then take only those, and category done means finished. A status still used by a task cannot be removed: move those tasks first. Moving a task to a project that does not use its status needs status on the link or unlink call.`,
    'create and update take body_format=notion to turn Notion markup (<b>, <toggle>, <callout>, <mention-page>) into Markdown before saving.',
    `batch runs up to ${MEMORY_LIMITS.batchMax} operations (each {action, client_ref?, ...its args}); atomic (default true) saves all or none and names the failing index; later operations use "@<client_ref>" in any id argument; the result maps each client_ref to its id and ref in refs.`,
    "Knowledge Hubs: add_company_hub makes a record (normally a note) one of the workspace's Knowledge Hubs, the entry points Agents read before company, product or marketing work; a workspace can have several. It takes id and optionally slug and display_order (lower lists first; a new hub goes last); calling it again on a hub changes its slug or order. Archived records are refused, and an archived hub is hidden until it is unarchived. remove_company_hub (id) only removes the hub entry, never the record. Link a hub to projects, personas and docs with related_to.",
    memoryWriteRequiredArgsText(),
    'Never store secrets or credentials; writes that contain one are refused.',
  ].join(' ');
}

const MEMORY_READ_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: Object.keys(MEMORY_READ_ACTION_ARGS) },
    query: { type: 'string', maxLength: MEMORY_LIMITS.queryMax },
    type: { type: 'string', enum: [...MEMORY_RECORD_TYPES] },
    status: {
      type: 'string',
      description: `search: a record status. Tasks: ${TASK_STATUSES_TEXT}, archived, or a status a project defines. Projects: ${MEMORY_PROJECT_STATUSES.join(', ')}. Notes, people, concepts and sources: ${MEMORY_NOTE_STATUSES.join(', ')}. Decisions: ${MEMORY_DECISION_STATUSES.join(', ')}. sprints: planned, active, completed, or current (= active), next (first planned), future (later planned), done (= completed).`,
    },
    priority: {
      type: 'string',
      enum: [...MEMORY_TASK_PRIORITIES, MEMORY_NO_PRIORITY],
      description: 'none finds tasks without a priority.',
    },
    tag: { type: 'string' },
    project_id: ID_SCHEMA,
    assignee_id: {
      type: 'string',
      description: 'Tasks linked to this member user id or Agent id.',
    },
    assigned_to_me: {
      type: 'boolean',
      description: 'Tasks assigned to the calling Agent (by its id, else its name).',
    },
    sort: {
      type: 'string',
      enum: ['priority'],
      description: 'priority: urgent first, tasks with no priority after low.',
    },
    hub: {
      type: 'string',
      enum: [...MEMORY_HUB_FILTERS],
      description:
        'search: exclude leaves out Knowledge Hubs, only returns just them; omit for all records.',
    },
    space: {
      type: 'string',
      enum: [...MEMORY_SPACES],
      description:
        'search: only Knowledge (hubs, people, concepts, sources, and notes and decisions outside projects) or only Project records; omit for all records.',
    },
    markdown: {
      type: 'boolean',
      default: false,
      description: 'hub_index: also return the index as a Markdown document.',
    },
    scope: {
      type: 'string',
      enum: ['workspace', 'all'],
      description: 'sprints without project_id: workspace (default) or all (every sprint).',
    },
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
        'search: backlog (tasks with no sprint), active or current, next, future, or a sprint slug (a project sprint with project_id, else a workspace sprint). board: active (default), current, next or a slug.',
    },
    slug: {
      type: 'string',
      description: 'sprint: the slug within project_id, or of a workspace sprint without it.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: MEMORY_LINT_LIMITS.findingsMax,
      description: `search, history: up to ${MEMORY_LIMITS.searchLimitMax}. neighbours, graph: records, up to ${MEMORY_GRAPH_LIMITS.nodesMax}. lint: findings, up to ${MEMORY_LINT_LIMITS.findingsMax}.`,
    },
    cursor: { type: 'string', description: 'next_cursor from the previous search page.' },
    id: ID_SCHEMA,
    before_revision: { type: 'integer', minimum: 1 },
    from_id: { ...ID_SCHEMA, description: 'path: the record to start from (uuid or ref).' },
    to_id: { ...ID_SCHEMA, description: 'path: the record to reach (uuid or ref).' },
    depth: {
      type: 'integer',
      minimum: 1,
      maximum: MEMORY_GRAPH_LIMITS.pathDepthMax,
      description: `neighbours, graph: links away from id, 1 (default) to ${MEMORY_GRAPH_LIMITS.depthMax}. path: the longest path, up to ${MEMORY_GRAPH_LIMITS.pathDepthMax} (default).`,
    },
    link_types: {
      type: 'array',
      items: { type: 'string', enum: [...MEMORY_LINK_TYPES] },
      minItems: 1,
      description: 'backlinks, neighbours, graph, path: only these link types.',
    },
    types: {
      type: 'array',
      items: { type: 'string', enum: [...MEMORY_RECORD_TYPES] },
      minItems: 1,
      description: 'neighbours, graph: only records of these types, not passing through others.',
    },
    include_removed: {
      type: 'boolean',
      default: false,
      description: 'backlinks, neighbours, graph: also links that were removed.',
    },
    stale_days: {
      type: 'integer',
      minimum: 1,
      maximum: MEMORY_LINT_LIMITS.staleDaysMax,
      default: MEMORY_LINT_LIMITS.staleDaysDefault,
      description: 'lint: days without an update before a Knowledge page is stale.',
    },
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
    aliases: {
      type: 'array',
      items: { type: 'string', maxLength: MEMORY_LIMITS.aliasMax },
      maxItems: MEMORY_LIMITS.aliasesMax,
      description: 'create: other names [[wikilinks]] find this record by.',
    },
    status: {
      type: 'string',
      description: `create: tasks take ${TASK_STATUSES_TEXT} (archived is set only by action=archive), or in a project with its own statuses, one of those. Omit for the first to-do status. Projects: planned, active, paused, done. Decisions: ${MEMORY_DECISION_STATUSES.join(', ')}. link and unlink (contains, tasks only): the status the task gets where it is going, needed when its current one is not used there.`,
    },
    fields: {
      type: 'object',
      description:
        'project: statuses, its own task statuses in board order ([{key, label, category: todo|active|waiting|done, tone?}]; null returns to the defaults). task: priority (urgent|high|medium|low; omit for none, null clears), area, assignee (text), due (YYYY-MM-DD), order. decision: decided_on (YYYY-MM-DD). person: role, org. source: url, author, published_on (YYYY-MM-DD). All but project and task: space (knowledge|project), only to override where the record belongs; null returns to the derived space.',
    },
    parent_project_id: {
      ...ID_SCHEMA,
      description:
        'create only: the project (uuid or ref) to contain the new record. The record and its contains link are written together or not at all.',
    },
    key: {
      type: 'string',
      description:
        'Projects: 2 to 6 upper-case letters or digits starting with a letter (DEV). Derived from the title when omitted on create.',
    },
    assignee: {
      description:
        'Tasks: {user_id} for a workspace member, {agent_connection_id, name} for an Agent (name needed the first time), text, or null to clear.',
      oneOf: [
        { type: 'string', maxLength: MEMORY_LIMITS.assigneeMax },
        { type: 'null' },
        {
          type: 'object',
          properties: {
            user_id: { type: 'string' },
            agent_connection_id: { type: 'string' },
            name: { type: 'string', maxLength: MEMORY_LIMITS.assigneeMax },
          },
          additionalProperties: false,
        },
      ],
    },
    body_format: {
      type: 'string',
      enum: ['markdown', 'notion'],
      description: 'notion converts Notion markup to Markdown before saving. Default markdown.',
    },
    id: ID_SCHEMA,
    expected_revision: { type: 'integer', minimum: 1 },
    reason: REASON_SCHEMA,
    patch: {
      type: 'object',
      description:
        'update: title, body, tags, aliases (replaces the list), status, fields. sprint_update: name, slug, goal, starts_on, ends_on, position (null clears goal and dates).',
      properties: {
        title: { type: 'string' },
        body: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        aliases: { type: 'array', items: { type: 'string' } },
        status: {
          type: 'string',
          description: `Tasks: ${TASK_STATUSES_TEXT}, or a status its project defines.`,
        },
        fields: { type: 'object', description: 'null clears a field.' },
        key: { type: 'string', description: 'Projects: a new key.' },
        assignee: { description: 'Tasks: like the top-level assignee.' },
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
    link_type: { type: 'string', enum: [...MEMORY_MANUAL_LINK_TYPES] },
    replace_parent: { type: 'boolean' },
    project_id: {
      ...ID_SCHEMA,
      description: 'sprint_create: the project (uuid or ref). Omit for a workspace sprint.',
    },
    sprint_id: {
      type: 'string',
      description: 'Sprint id (uuid). On task create/update, moves the task into that sprint.',
    },
    backlog: {
      type: 'boolean',
      description: 'true moves the task(s) to the backlog (no sprint).',
    },
    name: { type: 'string', maxLength: MEMORY_SPRINT_LIMITS.nameMax },
    slug: {
      type: ['string', 'null'],
      description:
        'Lowercase, hyphens. sprint_create: derived from name when omitted. add_company_hub: optional short name for the Knowledge Hub, unique in the workspace; null clears it.',
    },
    display_order: {
      type: 'integer',
      minimum: 0,
      description:
        'add_company_hub: where the Knowledge Hub lists, lowest first. A new hub goes last.',
    },
    goal: { type: 'string', maxLength: MEMORY_SPRINT_LIMITS.goalMax },
    starts_on: { type: 'string', description: 'YYYY-MM-DD' },
    ends_on: { type: 'string', description: 'YYYY-MM-DD, on or after starts_on.' },
    position: { type: 'integer', minimum: 0 },
    task_ids: {
      type: 'array',
      items: ID_SCHEMA,
      minItems: 1,
      maxItems: MEMORY_SPRINT_LIMITS.assignMax,
    },
    source_sprint_ids: {
      type: 'array',
      items: { type: 'string' },
      minItems: 1,
      maxItems: MEMORY_SPRINT_LIMITS.mergeSourcesMax,
      description: 'sprint_merge: the sprints to fold into target_sprint_id.',
    },
    target_sprint_id: { type: 'string', description: 'sprint_merge: the sprint that remains.' },
    operations: {
      type: 'array',
      minItems: 1,
      maxItems: MEMORY_LIMITS.batchMax,
      description: `batch: up to ${MEMORY_LIMITS.batchMax} operations, each {action, client_ref?, ...that action's arguments}. Actions: ${MEMORY_BATCH_ACTIONS.join(', ')}. Later operations use "@<client_ref>" as any id.`,
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: [...MEMORY_BATCH_ACTIONS] },
          client_ref: { type: 'string', maxLength: MEMORY_LIMITS.clientRefMax },
        },
        required: ['action'],
      },
    },
    atomic: {
      type: 'boolean',
      default: true,
      description: 'batch: true saves every operation or none; false runs each on its own.',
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

/** A tool schema with the File actions and their arguments added. */
function withFileActions<T extends { properties: Record<string, unknown> }>(
  schema: T,
  actions: Readonly<Record<string, readonly string[]>>,
  properties: Record<string, unknown>,
): T {
  const { action } = schema.properties as { action: { type: string; enum: string[] } };
  return {
    ...schema,
    properties: {
      ...schema.properties,
      action: { ...action, enum: [...action.enum, ...Object.keys(actions)] },
      ...properties,
    },
  };
}

/**
 * The two tool definitions in MCP shape (name, description, inputSchema,
 * annotations). `files` adds the File actions, for a server whose store supports
 * them; pass the same flag to `callMemoryTool`. Default false.
 */
export function memoryToolDefinitions(
  options: { prefix?: string; files?: boolean } = {},
): MemoryToolDefinition[] {
  const names = memoryToolNames(options.prefix);
  const files = options.files === true;
  return [
    {
      name: names.read,
      kind: 'read',
      description: files
        ? `${readDescription(names)} ${fileReadDescription(names)}`
        : readDescription(names),
      inputSchema: files
        ? withFileActions(MEMORY_READ_SCHEMA, FILE_READ_ACTION_ARGS, FILE_READ_SCHEMA_PROPERTIES)
        : MEMORY_READ_SCHEMA,
      annotations: {
        title: 'Knowledge and Projects',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: names.write,
      kind: 'write',
      description: files
        ? `${writeDescription(names)} ${fileWriteDescription(names)}`
        : writeDescription(names),
      inputSchema: files
        ? withFileActions(MEMORY_WRITE_SCHEMA, FILE_WRITE_ACTION_ARGS, FILE_WRITE_SCHEMA_PROPERTIES)
        : MEMORY_WRITE_SCHEMA,
      annotations: {
        title: 'Write Knowledge and Projects',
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
  | {
      ok: true;
      payload: Record<string, unknown>;
      /** Images to send as blocks of their own. `memoryToolContent` builds the MCP `content`. */
      images?: ToolImageContent[];
    }
  | { ok: false; error: MemoryToolErrorBody };

export interface MemoryToolContext extends MemoryWriteContext {
  /** The actor recorded on writes. Defaults to the store's default actor. */
  actor?: MemoryActor;
  /** Tool names used in messages that point at the other tool. Defaults to unprefixed. */
  names?: MemoryToolNames;
  /** Answer the File actions. The same flag as for `memoryToolDefinitions`. Default false. */
  files?: boolean;
  /**
   * How an Agent can open a File that `file_content` cannot return, such as a
   * video: a link that expires, or a local path. Called only for an uploaded File
   * of the caller's workspace that is not archived. Without it, or when it returns
   * null, the Agent is told the File cannot be read inline.
   */
  resolveFileAccess?: FileAccessResolver;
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
    ...(result.unresolvedLinks ? { unresolved_links: result.unresolvedLinks } : {}),
  };
}

/** The record behind a hub write, without its body. */
function hubRecordView(record: MemoryRecord): Record<string, unknown> {
  return {
    id: record.id,
    number: record.number ?? null,
    ref: record.ref ?? null,
    type: record.type,
    title: record.title,
    archived: record.archivedAt !== null,
    ...(record.url ? { url: record.url } : {}),
  };
}

/** Missing required arguments, all of them, in one error. */
function missingArgsError(
  tool: string,
  action: string,
  args: Record<string, unknown>,
): MemoryError | null {
  const required = MEMORY_WRITE_REQUIRED_ARGS[action] ?? FILE_WRITE_REQUIRED_ARGS[action] ?? [];
  const missing = required.filter((key) => {
    if (key === 'reason' && action === 'sprint_complete' && args.dry_run === true) return false;
    const value = args[key];
    return (
      value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
    );
  });
  if (missing.length === 0) return null;
  return new MemoryError(
    'validation_failed',
    `${tool} action=${action} is missing ${missing.join(', ')}. It needs: ${required.join(', ')}.`,
    { field: missing[0], missing },
  );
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
      const options = await searchOptions(store, args, scope);
      const result = await store.search(options, {
        ...(scope ?? {}),
        ...(context.actor ? { actor: context.actor } : {}),
      });
      return {
        action,
        items: result.items.map((hit) =>
          searchItemView(
            hit.record,
            hit.rank,
            hit.record.type === 'task' ? (hit.sprint ?? null) : undefined,
            hit.isCompanyHub === true,
            hit.space,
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
        is_company_hub: Boolean(found.hub),
        ...(found.space ? { space: found.space } : {}),
        ...(found.hub ? { company_hub: hubView(found.hub) } : {}),
        ...(found.files ? { files: found.files.map(recordFileView) } : {}),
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
      const projectId = optionalId(args, 'project_id');
      const scopeArg = optionalString(args, 'scope');
      const status = optionalString(args, 'status');
      const sprints = await store.listSprints(
        projectId ?? null,
        {
          includeArchived: optionalBoolean(args, 'include_archived') ?? false,
          ...(scopeArg !== undefined ? { scope: scopeArg as 'workspace' | 'all' } : {}),
          ...(status !== undefined ? { status } : {}),
        },
        scope,
      );
      return {
        action,
        project_id: args.project_id ?? null,
        scope: projectId !== undefined ? 'project' : (scopeArg ?? 'workspace'),
        active_sprint_id:
          sprints.find(
            (s) =>
              s.status === 'active' &&
              !s.archivedAt &&
              (projectId === undefined ? !s.projectId : true),
          )?.id ?? null,
        sprints: sprints.map(sprintWithCountsView),
      };
    }
    case 'board': {
      const sprintId = optionalString(args, 'sprint_id');
      const sprint = optionalString(args, 'sprint');
      const projectId = optionalId(args, 'project_id');
      const board = await store.getBoard(
        {
          ...(sprintId !== undefined ? { sprintId } : {}),
          ...(sprint !== undefined ? { sprint } : {}),
          ...(projectId !== undefined ? { projectId } : {}),
        },
        scope,
      );
      return { action, ...boardView(board) };
    }
    case 'assignees': {
      const options = await store.listAssignees(scope);
      return { action, assignees: options.map(assigneeOptionView) };
    }
    case 'hubs':
      return {
        action,
        ...(await listKnowledgeHubs(store, {
          ...(scope ?? {}),
          writeTool: (context.names ?? memoryToolNames()).write,
        })),
        ...(await listActiveWork(store, scope)),
      };
    case 'hub_index': {
      const id = optionalId(args, 'id');
      if (id === undefined) throw invalidArg('id', 'id is required: the Knowledge Hub.');
      const markdown = optionalBoolean(args, 'markdown') === true;
      const index = await store.getHubIndex(
        id,
        { includeArchived: optionalBoolean(args, 'include_archived') ?? false },
        scope,
      );
      return { action, ...hubIndexView(index, { markdown }) };
    }
    case 'backlinks':
      return {
        action,
        ...backlinksView(
          await store.getBacklinks(requiredId(args, 'id'), graphOptions(args), scope),
        ),
      };
    case 'neighbours':
      return {
        action,
        ...neighboursView(await store.getGraph(requiredId(args, 'id'), graphOptions(args), scope)),
      };
    case 'graph':
      return {
        action,
        ...graphView(await store.getGraph(requiredId(args, 'id'), graphOptions(args), scope)),
      };
    case 'path':
      return {
        action,
        ...pathView(
          await store.getPath(
            requiredId(args, 'from_id'),
            requiredId(args, 'to_id'),
            graphOptions(args),
            scope,
          ),
        ),
      };
    case 'lint': {
      const id = optionalId(args, 'id');
      const staleDays = optionalNumber(args, 'stale_days');
      const limit = optionalNumber(args, 'limit');
      const report = await store.lint(
        {
          ...(id !== undefined ? { id } : {}),
          ...(staleDays !== undefined ? { staleDays } : {}),
          ...(limit !== undefined ? { limit } : {}),
        },
        scope,
      );
      return { action, ...lintReportView(report) };
    }
    default: {
      const sprintId = optionalString(args, 'sprint_id');
      const projectId = optionalId(args, 'project_id');
      const slug = optionalString(args, 'slug');
      if (sprintId !== undefined && (projectId !== undefined || slug !== undefined)) {
        throw invalidArg(
          'sprint_id',
          'Pass sprint_id, or slug (with project_id for a project sprint), not both.',
        );
      }
      if (sprintId === undefined && slug === undefined) {
        throw invalidArg(
          'sprint_id',
          'Pass sprint_id, or slug (with project_id for a project sprint).',
        );
      }
      const detail = await store.getSprint(
        sprintId !== undefined
          ? { sprintId }
          : { ...(projectId !== undefined ? { projectId } : {}), slug: slug! },
        scope,
      );
      return { action, ...sprintDetailView(detail) };
    }
  }
}

/** An id argument: a string, or a whole number (a record number). */
function optionalId(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  if (typeof value !== 'string') throw invalidArg(key, `${key} must be an id or a ref.`);
  return value;
}

function requiredId(args: Record<string, unknown>, key: string): string {
  const value = optionalId(args, key);
  if (value === undefined) throw invalidArg(key, `${key} is required.`);
  return value;
}

/** The options the graph reads share. Each action's argument list says which it takes. */
function graphOptions(args: Record<string, unknown>): MemoryGraphOptions {
  const depth = optionalNumber(args, 'depth');
  const limit = optionalNumber(args, 'limit');
  return {
    ...(depth !== undefined ? { depth } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(args.link_types !== undefined ? { linkTypes: args.link_types as MemoryLinkType[] } : {}),
    ...(args.types !== undefined ? { types: args.types as MemoryRecordType[] } : {}),
    includeArchived: optionalBoolean(args, 'include_archived') ?? false,
    includeRemoved: optionalBoolean(args, 'include_removed') ?? false,
  };
}

function idArg(args: Record<string, unknown>, key: string): string {
  return (optionalId(args, key) ?? args[key]) as string;
}

function bodyFormat(args: Record<string, unknown>): 'markdown' | 'notion' {
  const value = optionalString(args, 'body_format');
  if (value === undefined || value === 'markdown') return 'markdown';
  if (value === 'notion') return 'notion';
  throw invalidArg('body_format', 'body_format must be markdown or notion.');
}

/** The body as saved: Notion markup normalised when body_format=notion. */
function bodyArg(value: unknown, format: 'markdown' | 'notion'): unknown {
  return format === 'notion' && typeof value === 'string' ? normalizeNotionMarkup(value) : value;
}

/** A memory_write call's record change, from snake_case arguments. */
export function memoryChangeFromArgs(action: string, args: Record<string, unknown>): MemoryChange {
  switch (action) {
    case 'create': {
      const format = bodyFormat(args);
      return {
        kind: 'create',
        type: args.type as MemoryRecordType,
        title: args.title as string,
        ...(args.body !== undefined ? { body: bodyArg(args.body, format) as string } : {}),
        ...(args.tags !== undefined ? { tags: args.tags as string[] } : {}),
        ...(args.aliases !== undefined ? { aliases: args.aliases as string[] } : {}),
        ...(args.status !== undefined ? { status: args.status as string } : {}),
        ...(args.fields !== undefined ? { fields: args.fields as Record<string, unknown> } : {}),
        ...(args.parent_project_id !== undefined
          ? { parentProjectId: idArg(args, 'parent_project_id') }
          : {}),
        ...(args.sprint_id !== undefined ? { sprintId: args.sprint_id as string } : {}),
        ...(args.key !== undefined ? { key: args.key as string } : {}),
        ...(args.assignee !== undefined ? { assignee: args.assignee as never } : {}),
      };
    }
    case 'update': {
      const sprintId = optionalString(args, 'sprint_id');
      const backlog = optionalBoolean(args, 'backlog');
      if (backlog === false) {
        throw invalidArg('backlog', 'backlog only takes true (move the task to the backlog).');
      }
      if (sprintId !== undefined && backlog) {
        throw invalidArg('sprint_id', 'Pass sprint_id or backlog: true, not both.');
      }
      const format = bodyFormat(args);
      let patch = args.patch as Record<string, unknown> | undefined;
      if (args.key !== undefined || args.assignee !== undefined) {
        if (patch !== undefined && (typeof patch !== 'object' || patch === null)) {
          throw invalidArg('patch', 'patch must be an object.');
        }
        patch = {
          ...(patch ?? {}),
          ...(args.key !== undefined ? { key: args.key } : {}),
          ...(args.assignee !== undefined ? { assignee: args.assignee } : {}),
        };
      }
      if (patch && typeof patch === 'object' && 'body' in patch) {
        patch = { ...patch, body: bodyArg(patch.body, format) };
      }
      return {
        kind: 'update',
        id: idArg(args, 'id'),
        expectedRevision: args.expected_revision as number,
        reason: args.reason as string,
        patch: patch as never,
        ...(sprintId !== undefined ? { sprintId } : backlog ? { sprintId: null } : {}),
      };
    }
    case 'archive':
    case 'unarchive':
      return {
        kind: action,
        id: idArg(args, 'id'),
        reason: args.reason as string,
        ...(args.expected_revision !== undefined
          ? { expectedRevision: args.expected_revision as number }
          : {}),
      };
    case 'link':
      return {
        kind: 'link',
        fromId: idArg(args, 'from_id'),
        toId: idArg(args, 'to_id'),
        linkType: args.link_type as never,
        ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        ...(args.replace_parent !== undefined
          ? { replaceParent: args.replace_parent as boolean }
          : {}),
        ...(args.status !== undefined ? { status: args.status as string } : {}),
      };
    default:
      return {
        kind: 'unlink',
        fromId: idArg(args, 'from_id'),
        toId: idArg(args, 'to_id'),
        linkType: args.link_type as never,
        reason: args.reason as string,
        ...(args.status !== undefined ? { status: args.status as string } : {}),
      };
  }
}

/** One write action's arguments (snake_case) as a store operation. */
export function memoryOperationFromArgs(
  action: MemoryBatchAction,
  args: Record<string, unknown>,
): MemoryBatchOperation {
  switch (action) {
    case 'create':
    case 'update':
    case 'archive':
    case 'unarchive':
    case 'link':
    case 'unlink':
      return { action, change: memoryChangeFromArgs(action, args) };
    case 'sprint_create': {
      const projectId = optionalId(args, 'project_id');
      return {
        action,
        input: {
          ...(projectId !== undefined ? { projectId } : {}),
          name: requiredString(args, 'name'),
          ...(args.slug !== undefined ? { slug: args.slug as string } : {}),
          ...(args.goal !== undefined ? { goal: args.goal as string } : {}),
          ...(args.starts_on !== undefined ? { startsOn: args.starts_on as string } : {}),
          ...(args.ends_on !== undefined ? { endsOn: args.ends_on as string } : {}),
          ...(args.position !== undefined ? { position: args.position as number } : {}),
          ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        },
      };
    }
    case 'sprint_update':
      return {
        action,
        input: {
          sprintId: requiredString(args, 'sprint_id'),
          expectedRevision: args.expected_revision as number,
          reason: args.reason as string,
          patch: sprintPatchFromArgs(args.patch),
        },
      };
    case 'sprint_start':
      return {
        action,
        input: {
          sprintId: requiredString(args, 'sprint_id'),
          ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        },
      };
    case 'sprint_assign': {
      const sprintId = optionalString(args, 'sprint_id');
      const backlog = optionalBoolean(args, 'backlog');
      const taskIds = Array.isArray(args.task_ids)
        ? (args.task_ids as unknown[]).map((id) =>
            typeof id === 'number' && Number.isInteger(id) ? String(id) : id,
          )
        : args.task_ids;
      return {
        action,
        input: {
          taskIds: taskIds as string[],
          ...(sprintId !== undefined ? { sprintId } : {}),
          ...(backlog !== undefined ? { backlog } : {}),
          ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        },
      };
    }
    case 'sprint_complete': {
      const unfinishedTo = optionalString(args, 'unfinished_to');
      return {
        action,
        input: {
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
      };
    }
    case 'sprint_archive':
      return {
        action,
        input: { sprintId: requiredString(args, 'sprint_id'), reason: args.reason as string },
      };
    case 'add_company_hub':
      return {
        action,
        input: {
          id: idArg(args, 'id'),
          ...(args.slug !== undefined ? { slug: args.slug as string | null } : {}),
          ...(args.display_order !== undefined
            ? { displayOrder: args.display_order as number }
            : {}),
        },
      };
    case 'remove_company_hub':
      return { action, input: { id: idArg(args, 'id') } };
    default:
      return {
        action: 'sprint_merge',
        input: {
          sourceSprintIds: args.source_sprint_ids as string[],
          targetSprintId: requiredString(args, 'target_sprint_id'),
          ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
        },
      };
  }
}

/** Run one operation through the matching store method (not commitBatch). */
async function runOperation(
  store: MemoryStore,
  operation: MemoryBatchOperation,
  context: MemoryWriteContext,
): Promise<MemoryBatchOperationResult> {
  switch (operation.action) {
    case 'create':
    case 'update':
    case 'archive':
    case 'unarchive':
    case 'link':
    case 'unlink':
      return store.commitChange({ ...context, change: operation.change });
    case 'sprint_create':
      return store.createSprint(operation.input, context);
    case 'sprint_update':
      return store.updateSprint(operation.input, context);
    case 'sprint_start':
      return store.startSprint(operation.input, context);
    case 'sprint_assign':
      return store.assignSprint(operation.input, context);
    case 'sprint_complete':
      return store.completeSprint(operation.input, context);
    case 'sprint_archive':
      return store.archiveSprint(operation.input, context);
    case 'add_company_hub':
      return store.addHub(operation.input, context);
    case 'remove_company_hub':
      return store.removeHub(operation.input, context);
    default:
      return store.mergeSprints(operation.input, context);
  }
}

/** The tool payload for one write action's result. */
export function memoryWriteResultView(
  action: MemoryBatchAction,
  result: MemoryBatchOperationResult,
): Record<string, unknown> {
  switch (action) {
    case 'create':
    case 'update':
    case 'archive':
    case 'unarchive':
    case 'link':
    case 'unlink':
      return commitView(action, result as CommitResult);
    case 'sprint_create':
    case 'sprint_update':
    case 'sprint_start':
      return { action, sprint: sprintView(result as MemorySprint) };
    case 'sprint_assign': {
      const assigned = result as MemorySprintAssignResult;
      return {
        action,
        sprint: assigned.sprint ? sprintView(assigned.sprint) : null,
        moved: assigned.moved.map((record) => ({
          id: record.id,
          number: record.number ?? null,
          ref: record.ref ?? null,
          title: record.title,
          revision: record.revision,
          sprint_id: record.sprintId ?? null,
          ...(record.url ? { url: record.url } : {}),
        })),
        unchanged_ids: assigned.unchangedIds,
      };
    }
    case 'sprint_complete': {
      const completed = result as MemorySprintCompleteResult;
      if (!completed.completed) {
        return {
          action,
          completed: false,
          message:
            'Nothing changed. Unfinished tasks need a destination: call again with unfinished_to=backlog or unfinished_to=next_sprint (dry_run=false).',
          preview: completionPreviewView(completed.preview),
        };
      }
      return {
        action,
        completed: true,
        sprint: sprintView(completed.sprint),
        completion_stats: completed.stats,
        next_sprint: completed.nextSprint ? sprintView(completed.nextSprint) : null,
        moved_task_ids: completed.movedTaskIds,
      };
    }
    case 'sprint_archive': {
      const archived = result as MemorySprintArchiveResult;
      return { action, sprint: sprintView(archived.sprint), moved_task_ids: archived.movedTaskIds };
    }
    case 'add_company_hub': {
      const added = result as MemoryHubAddResult;
      return {
        action,
        created: added.created,
        company_hub: hubView(added.hub),
        record: hubRecordView(added.record),
      };
    }
    case 'remove_company_hub': {
      const removed = result as MemoryHubRemoveResult;
      return { action, removed: true, record: hubRecordView(removed.record) };
    }
    default:
      return { action, ...mergeResultView(result as MemorySprintMergeResult) };
  }
}

/**
 * The write's one hint, as a payload part: set when it created a decision or
 * note that no Knowledge Hub is linked to. The write is already saved, so a
 * failed lookup only drops the hint.
 */
async function writeHint(
  store: MemoryStore,
  results: ReadonlyArray<{ action: MemoryBatchAction; result: MemoryBatchOperationResult }>,
  context: MemoryWriteContext,
): Promise<{ hint?: string }> {
  const created = results
    .filter(({ action }) => action === 'create')
    .map(({ result }) => (result as CommitResult).record);
  const scope =
    context.workspaceId === undefined ? undefined : { workspaceId: context.workspaceId };
  try {
    return (await hasUnlinkedKnowledge(store, created, scope))
      ? { hint: UNLINKED_KNOWLEDGE_HINT }
      : {};
  } catch {
    return {};
  }
}

/** Check one batch operation's shape and arguments; returns it as a store operation. */
function batchOperation(tool: string, raw: unknown, index: number): MemoryBatchOperation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MemoryError('validation_failed', `operations[${index}] must be an object.`, {
      field: 'operations',
      index,
    });
  }
  const { client_ref: clientRef, ...args } = raw as Record<string, unknown>;
  const action = typeof args.action === 'string' ? args.action : '';
  if (!(MEMORY_BATCH_ACTIONS as readonly string[]).includes(action)) {
    throw new MemoryError(
      'validation_failed',
      `operations[${index}].action must be one of: ${MEMORY_BATCH_ACTIONS.join(', ')}.`,
      { field: 'operations', index },
    );
  }
  const unknown = checkArguments(
    `${tool} operations[${index}]`,
    action,
    args,
    MEMORY_WRITE_ACTION_ARGS,
  );
  if (unknown) {
    throw new MemoryError('validation_failed', unknown, { field: 'operations', index });
  }
  const missing = missingArgsError(`${tool} operations[${index}]`, action, args);
  if (missing) {
    throw new MemoryError(missing.code, missing.message, { ...missing.details, index });
  }
  if (clientRef !== undefined && typeof clientRef !== 'string') {
    throw new MemoryError('validation_failed', `operations[${index}].client_ref must be text.`, {
      field: 'client_ref',
      index,
    });
  }
  return {
    ...memoryOperationFromArgs(action as MemoryBatchAction, args),
    ...(clientRef !== undefined ? { clientRef } : {}),
  };
}

async function runBatch(
  store: MemoryStore,
  tool: string,
  args: Record<string, unknown>,
  context: MemoryWriteContext,
  names: MemoryToolNames,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(args.operations) || args.operations.length === 0) {
    throw invalidArg('operations', 'operations must list 1 or more operations.');
  }
  if (args.operations.length > MEMORY_LIMITS.batchMax) {
    throw invalidArg(
      'operations',
      `operations can list at most ${MEMORY_LIMITS.batchMax} operations per batch.`,
    );
  }
  const atomic = optionalBoolean(args, 'atomic');
  const operations = args.operations.map((raw, index) => batchOperation(tool, raw, index));
  const result = await store.commitBatch(
    { operations, ...(atomic !== undefined ? { atomic } : {}) },
    context,
  );
  return {
    action: 'batch',
    atomic: result.atomic,
    ok: result.results.every((item) => item.ok),
    results: result.results.map((item) =>
      item.ok
        ? {
            index: item.index,
            ok: true,
            result: memoryWriteResultView(item.action, item.result),
          }
        : { index: item.index, ok: false, error: memoryErrorBody(item.error, names) },
    ),
    refs: result.clientRefs,
    ...(await writeHint(
      store,
      result.results.filter((item) => item.ok),
      context,
    )),
  };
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
  const fileTable = kind === 'read' ? FILE_READ_ACTION_ARGS : FILE_WRITE_ACTION_ARGS;
  const table = {
    ...(kind === 'read' ? MEMORY_READ_ACTION_ARGS : MEMORY_WRITE_ACTION_ARGS),
    ...(context.files === true ? fileTable : {}),
  };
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
      if (Object.hasOwn(fileTable, action)) {
        const scope =
          context.workspaceId === undefined ? undefined : { workspaceId: context.workspaceId };
        return {
          ok: true,
          ...(await runFileRead(store, action, args, scope, context.resolveFileAccess)),
        };
      }
      return { ok: true, payload: await runRead(store, action, args, context) };
    }
    const missing = missingArgsError(tool, action, args);
    if (missing) throw missing;
    if (Object.hasOwn(fileTable, action)) {
      return { ok: true, payload: await runFileWrite(store, action, args, writeContext) };
    }
    if (action === 'batch') {
      return { ok: true, payload: await runBatch(store, tool, args, writeContext, names) };
    }
    const operation = memoryOperationFromArgs(action as MemoryBatchAction, args);
    const result = await runOperation(store, operation, writeContext);
    return {
      ok: true,
      payload: {
        ...memoryWriteResultView(operation.action, result),
        ...(await writeHint(store, [{ action: operation.action, result }], writeContext)),
      },
    };
  } catch (error) {
    if (isMemoryError(error)) {
      return { ok: false, error: memoryErrorBody(error, names) };
    }
    throw error;
  }
}
