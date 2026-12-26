/**
 * Snake_case views of memory objects for tool results and JSON output, and the
 * search-argument parsing the tools share. One place, so every surface returns
 * the same shapes.
 */
import type { MemoryStore } from './store.js';
import {
  MEMORY_LIMITS,
  MEMORY_STATUSES_BY_TYPE,
  MemoryError,
  type MemoryAssignee,
  type MemoryAssigneeOption,
  type MemoryBoard,
  type MemoryHub,
  type MemoryLink,
  type MemoryLinkView,
  type MemoryRecord,
  type MemoryRecordType,
  type MemoryRevision,
  type MemoryScope,
  type MemorySearchOptions,
  type MemorySpace,
  type MemorySprint,
  type MemorySprintCompletionPreview,
  type MemorySprintDetail,
  type MemorySprintMergeResult,
  type MemorySprintRef,
  type MemorySprintWithCounts,
} from './types.js';
import { normalizeTaskTextFilter, normalizeUpdatedSince } from './validate.js';

/** Every built-in status any record type can hold. Projects can define more for their tasks. */
export const MEMORY_ALL_STATUSES: readonly string[] = [
  ...new Set(Object.values(MEMORY_STATUSES_BY_TYPE).flat()),
];

export function invalid(field: string, message: string): MemoryError {
  return new MemoryError('validation_failed', message, { field });
}

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

/** The assignee of a task as reads return it, or null. */
export function memoryAssigneeOf(record: MemoryRecord): MemoryAssignee | null {
  const name = typeof record.fields.assignee === 'string' ? record.fields.assignee : null;
  if (record.assigneeUserId) {
    return { kind: 'member', id: record.assigneeUserId, name: name ?? '' };
  }
  if (record.assigneeAgentConnectionId) {
    return { kind: 'agent', id: record.assigneeAgentConnectionId, name: name ?? '' };
  }
  return name ? { kind: 'text', name } : null;
}

/** number, ref, key, url, and for tasks priority and assignee: the fields every record view adds. */
function identityView(record: MemoryRecord): Record<string, unknown> {
  return {
    number: record.number ?? null,
    ref: record.ref ?? null,
    ...(record.type === 'project' ? { key: record.key ?? null } : {}),
    ...(record.url ? { url: record.url } : {}),
    ...(record.type === 'task'
      ? {
          priority: typeof record.fields.priority === 'string' ? record.fields.priority : null,
          assignee: memoryAssigneeOf(record),
        }
      : {}),
  };
}

export function memoryRecordView(record: MemoryRecord): Record<string, unknown> {
  return {
    id: record.id,
    ...identityView(record),
    type: record.type,
    title: record.title,
    body: record.body,
    tags: record.tags,
    status: record.status,
    fields: record.fields,
    ...(record.aliases?.length ? { aliases: record.aliases } : {}),
    revision: record.revision,
    archived: record.archivedAt !== null,
    archived_at: iso(record.archivedAt),
    created_at: iso(record.createdAt),
    created_by_name: record.createdByName,
    created_by_agent_connection_id: record.createdByAgentConnectionId,
    created_by_user_id: record.createdByUserId ?? null,
    updated_at: iso(record.updatedAt),
    updated_by_name: record.updatedByName,
    updated_by_agent_connection_id: record.updatedByAgentConnectionId,
    updated_by_user_id: record.updatedByUserId ?? null,
    ...(record.type === 'task' ? { sprint_id: record.sprintId ?? null } : {}),
  };
}

export const EXCERPT_CHARS = 280;

export function searchItemView(
  record: MemoryRecord,
  rank: number | null,
  sprint?: MemorySprintRef | null,
  isCompanyHub?: boolean,
  space?: MemorySpace,
): Record<string, unknown> {
  const body = record.body.trim();
  return {
    id: record.id,
    ...identityView(record),
    type: record.type,
    title: record.title,
    status: record.status,
    tags: record.tags,
    fields: record.fields,
    ...(record.aliases?.length ? { aliases: record.aliases } : {}),
    revision: record.revision,
    archived: record.archivedAt !== null,
    updated_at: iso(record.updatedAt),
    updated_by_name: record.updatedByName,
    excerpt: body.length > EXCERPT_CHARS ? `${body.slice(0, EXCERPT_CHARS)}…` : body,
    ...(rank === null ? {} : { rank }),
    ...(sprint === undefined ? {} : { sprint }),
    ...(isCompanyHub === undefined ? {} : { is_company_hub: isCompanyHub }),
    ...(space === undefined ? {} : { space }),
  };
}

export function sprintView(sprint: MemorySprint): Record<string, unknown> {
  return {
    id: sprint.id,
    project_id: sprint.projectId ?? null,
    scope: sprint.projectId ? 'project' : 'workspace',
    ...(sprint.label ? { label: sprint.label } : {}),
    ...(sprint.url ? { url: sprint.url } : {}),
    merged_into_sprint_id: sprint.mergedIntoSprintId ?? null,
    name: sprint.name,
    slug: sprint.slug,
    goal: sprint.goal,
    starts_on: sprint.startsOn,
    ends_on: sprint.endsOn,
    status: sprint.status,
    position: sprint.position,
    revision: sprint.revision,
    active: sprint.status === 'active' && sprint.archivedAt === null,
    archived: sprint.archivedAt !== null,
    started_at: iso(sprint.startedAt),
    completed_at: iso(sprint.completedAt),
    completion_stats: sprint.completionStats,
    archived_at: iso(sprint.archivedAt),
    created_at: iso(sprint.createdAt),
    created_by_name: sprint.createdByName,
    updated_at: iso(sprint.updatedAt),
    updated_by_name: sprint.updatedByName,
  };
}

export function sprintWithCountsView(sprint: MemorySprintWithCounts): Record<string, unknown> {
  return {
    ...sprintView(sprint),
    task_counts: {
      total: sprint.counts.total,
      done: sprint.counts.done,
      unfinished: sprint.counts.unfinished,
      by_status: sprint.counts.byStatus,
    },
  };
}

/** One sprint with tasks grouped by status, in the board order of its project's statuses. */
export function sprintDetailView(detail: MemorySprintDetail): Record<string, unknown> {
  const grouped: Record<string, Record<string, unknown>[]> = {};
  const statuses = detail.statuses?.map(({ status }) => status) ?? MEMORY_STATUSES_BY_TYPE.task;
  for (const status of statuses) {
    grouped[status] = [];
  }
  for (const task of detail.tasks) {
    if (!Object.hasOwn(grouped, task.status)) grouped[task.status] = [];
    grouped[task.status]!.push(searchItemView(task, null));
  }
  return {
    sprint: sprintWithCountsView(detail.sprint),
    tasks_by_status: grouped,
    tasks_truncated: detail.tasksTruncated,
  };
}

export function completionPreviewView(
  preview: MemorySprintCompletionPreview,
): Record<string, unknown> {
  return {
    sprint: sprintWithCountsView(preview.sprint),
    unfinished_tasks: preview.unfinishedTasks.map((task) => searchItemView(task, null)),
    candidate_next_sprints: preview.candidateNextSprints.map(sprintView),
    default_next_sprint_id: preview.defaultNextSprintId,
  };
}

/** A board: columns by task status, each task with its project ref and title. */
export function boardView(board: MemoryBoard): Record<string, unknown> {
  return {
    sprint: sprintWithCountsView(board.sprint),
    columns: board.columns.map((column) => ({
      status: column.status,
      label: column.label,
      ...(column.category ? { category: column.category } : {}),
      ...(column.tone ? { tone: column.tone } : {}),
      count: column.tasks.length,
      tasks: column.tasks.map(({ task, project }) => ({
        ...searchItemView(task, null),
        project: project
          ? { id: project.id, title: project.title, key: project.key, ref: project.ref }
          : null,
      })),
    })),
    tasks_truncated: board.tasksTruncated,
  };
}

export function mergeResultView(result: MemorySprintMergeResult): Record<string, unknown> {
  return {
    sprint: sprintView(result.sprint),
    sources: result.sources.map(sprintView),
    moved_task_ids: result.movedTaskIds,
  };
}

export function assigneeOptionView(option: MemoryAssigneeOption): Record<string, unknown> {
  return {
    kind: option.kind,
    ...(option.id ? { id: option.id } : {}),
    name: option.name,
    open_task_count: option.taskCount,
  };
}

export function linkView(link: MemoryLinkView): Record<string, unknown> {
  return {
    link_id: link.linkId,
    link_type: link.linkType,
    label: link.label,
    reason: link.reason,
    created_at: iso(link.createdAt),
    created_by_name: link.createdByName,
    created_by_user_id: link.createdByUserId ?? null,
    other: link.other,
  };
}

/** A Knowledge Hub entry: slug, order and who added it. */
export function hubView(hub: MemoryHub): Record<string, unknown> {
  return {
    record_id: hub.recordId,
    slug: hub.slug,
    display_order: hub.displayOrder,
    added_at: iso(hub.addedAt),
    added_by_name: hub.addedByName,
  };
}

export function storedLinkView(link: MemoryLink): Record<string, unknown> {
  return {
    id: link.id,
    from_id: link.fromId,
    to_id: link.toId,
    link_type: link.linkType,
    reason: link.reason,
    created_at: iso(link.createdAt),
    created_by_name: link.createdByName,
    created_by_user_id: link.createdByUserId ?? null,
    removed_at: iso(link.removedAt),
    removed_by_name: link.removedByName,
    removed_by_user_id: link.removedByUserId ?? null,
    removed_reason: link.removedReason,
  };
}

export function revisionView(revision: MemoryRevision): Record<string, unknown> {
  return {
    revision: revision.revision,
    change_kind: revision.changeKind,
    reason: revision.reason,
    actor_name: revision.actorName,
    agent_connection_id: revision.agentConnectionId,
    actor_user_id: revision.actorUserId ?? null,
    client: revision.client,
    created_at: iso(revision.createdAt),
    snapshot: revision.snapshot,
  };
}

export function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw invalid(key, `${key} must be text.`);
  }
  return value;
}

export function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw invalid(key, `${key} must be true or false.`);
  }
  return value;
}

/** Numbers pass through; the store checks they are whole and in range. */
export function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number') {
    throw invalid(key, `${key} must be a number.`);
  }
  return value;
}

/** A task free-text filter, checked here so bad input fails before any query. */
function optionalTaskText(
  args: Record<string, unknown>,
  key: string,
  max: number,
): string | undefined {
  const value = optionalString(args, key);
  return value === undefined ? undefined : normalizeTaskTextFilter(value, key, max);
}

function optionalUpdatedSince(args: Record<string, unknown>): string | undefined {
  const value = optionalString(args, 'updated_since');
  return value === undefined ? undefined : normalizeUpdatedSince(value, 'updated_since');
}

/** Search options from tool arguments (snake_case). */
export async function searchOptions(
  store: Pick<MemoryStore, 'getRecord'>,
  args: Record<string, unknown>,
  scope?: MemoryScope,
): Promise<MemorySearchOptions> {
  const type = optionalString(args, 'type');
  const status = optionalString(args, 'status');
  const projectId = optionalString(args, 'project_id');
  let includeArchived = optionalBoolean(args, 'include_archived');
  // Asking for archived records should not come back empty because they are hidden.
  if (status === 'archived' && includeArchived === undefined) {
    includeArchived = true;
  }
  if (projectId !== undefined) {
    // Throws not_found for a missing or other-workspace id.
    const project = await store.getRecord(projectId, scope);
    if (project.record.type !== 'project') {
      throw invalid(
        'project_id',
        `project_id must be a project; that record is a ${project.record.type}.`,
      );
    }
  }
  return {
    query: optionalString(args, 'query'),
    type: type as MemoryRecordType | undefined,
    status,
    priority: optionalString(args, 'priority') as MemorySearchOptions['priority'],
    tag: optionalString(args, 'tag'),
    projectId,
    assignee: optionalTaskText(args, 'assignee', MEMORY_LIMITS.assigneeMax),
    area: optionalTaskText(args, 'area', MEMORY_LIMITS.areaMax),
    updatedSince: optionalUpdatedSince(args),
    sprintId: optionalString(args, 'sprint_id'),
    sprint: optionalString(args, 'sprint'),
    assigneeId: optionalString(args, 'assignee_id'),
    assignedToMe: optionalBoolean(args, 'assigned_to_me'),
    sort: optionalString(args, 'sort') as MemorySearchOptions['sort'],
    hub: optionalString(args, 'hub') as MemorySearchOptions['hub'],
    space: optionalString(args, 'space') as MemorySearchOptions['space'],
    includeArchived: includeArchived ?? false,
    limit: optionalNumber(args, 'limit'),
    cursor: optionalString(args, 'cursor') ?? null,
  };
}

/** A history page: revisions newest first, plus the cursor for the next (older) page. */
export function historyPageView(
  revisions: MemoryRevision[],
  limit: number | undefined,
): { revisions: Record<string, unknown>[]; next_before_revision: number | null } {
  const pageSize = limit ?? MEMORY_LIMITS.historyLimitDefault;
  const last = revisions[revisions.length - 1];
  return {
    revisions: revisions.map(revisionView),
    next_before_revision:
      revisions.length >= pageSize && last && last.revision > 1 ? last.revision : null,
  };
}
