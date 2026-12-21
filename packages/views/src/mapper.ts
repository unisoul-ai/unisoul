import {
  SPRINT_VIEW_PRIORITIES,
  SPRINT_VIEW_SCHEMA_VERSION,
  SPRINT_VIEW_SPRINT_LABELS,
  SPRINT_VIEW_SPRINT_STATUSES,
  SPRINT_VIEW_STATUSES,
  SPRINT_VIEW_STATUS_LABELS,
  type SprintView,
  type SprintViewColumn,
  type SprintViewPriority,
  type SprintViewProject,
  type SprintViewSprintLabel,
  type SprintViewSprintStatus,
  type SprintViewStatus,
  type SprintViewTask,
  type SprintViewTotals,
} from './contract.js';

/**
 * The board a host hands to `toSprintView`. Structural on purpose: a
 * `MemoryBoard` from `@unisoul-ai/memory` fits as it is, and so does any host
 * object with these fields. Fields not listed here are never read.
 */
export interface SprintBoardInput {
  sprint: SprintBoardSprintInput;
  columns: ReadonlyArray<{ status: string; tasks: ReadonlyArray<SprintBoardTaskInput> }>;
  /** True when the sprint has more tasks than `columns` carries. */
  tasksTruncated: boolean;
}

export interface SprintBoardSprintInput {
  id: string;
  name: string;
  /** planned, active or completed. */
  status: string;
  /** Current, Next, Future or Done, in any letter case. */
  label?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  goal?: string | null;
  /** Counts over the whole sprint, from the store. */
  counts: { total: number; byStatus: Readonly<Record<string, number>> };
}

export interface SprintBoardTaskInput {
  task: {
    id: string;
    title: string;
    status: string;
    ref?: string | null;
    url?: string | null;
    /** Read: `priority`, `area` and `assignee` (the assignee's name). */
    fields?: Readonly<Record<string, unknown>> | null;
  };
  project: { title: string; ref?: string | null } | null;
}

export interface SprintViewOptions {
  /** Why there is no board, when `board` is null. Default: `no_active_sprint`. */
  missing?: 'no_active_sprint' | 'not_found';
  /** The project the board is filtered to, if any. */
  project?: { id: string; title: string; ref?: string | null } | null;
  /** When the board was read. Default: now. */
  asOf?: Date | string;
  /** The most tasks the host puts on a board, e.g. `MEMORY_SPRINT_LIMITS.sprintTasksMax`. */
  limit?: number | null;
  /** Overrides the sprint's own label. */
  label?: SprintViewSprintLabel;
}

/**
 * Map a sprint board to a SprintView v1. Pass `null` when there is no sprint to
 * show (none active, or the one asked for was not found).
 *
 * Column counts and totals come from `sprint.counts`, which cover the whole
 * sprint, never from the task list: that list is cut at the host's limit, and
 * a host may also filter it to one project.
 */
export function toSprintView(
  board: SprintBoardInput | null,
  options: SprintViewOptions = {},
): SprintView {
  const base = {
    schemaVersion: SPRINT_VIEW_SCHEMA_VERSION,
    asOf: isoTimestamp(options.asOf),
    project: projectOf(options.project),
    limit: countOf(options.limit, null),
  } as const;

  if (!board) {
    return {
      ...base,
      sprint: null,
      columns: SPRINT_VIEW_STATUSES.map((status) => column(status, 0, [])),
      totals: totalsOf(0, {}),
      truncated: false,
      emptyReason: options.missing ?? 'no_active_sprint',
    };
  }

  const { sprint } = board;
  const tasksByStatus = new Map<string, SprintViewTask[]>();
  for (const { status, tasks } of board.columns) {
    if (!isStatus(status)) continue;
    const list = tasksByStatus.get(status) ?? [];
    for (const entry of tasks) list.push(taskOf(entry, status));
    tasksByStatus.set(status, list);
  }
  const total = countOf(sprint.counts.total, 0);
  const sprintStatus = sprintStatusOf(sprint.status);

  return {
    ...base,
    sprint: {
      id: sprint.id,
      name: sprint.name,
      label: options.label ?? labelOf(sprint.label, sprintStatus),
      status: sprintStatus,
      startsOn: textOf(sprint.startsOn),
      endsOn: textOf(sprint.endsOn),
      goal: textOf(sprint.goal),
    },
    columns: SPRINT_VIEW_STATUSES.map((status) =>
      column(status, countOf(sprint.counts.byStatus[status], 0), tasksByStatus.get(status) ?? []),
    ),
    totals: totalsOf(total, sprint.counts.byStatus),
    truncated: board.tasksTruncated === true,
    emptyReason: total === 0 ? 'sprint_empty' : null,
  };
}

function column(
  status: SprintViewStatus,
  count: number,
  tasks: SprintViewTask[],
): SprintViewColumn {
  return { status, label: SPRINT_VIEW_STATUS_LABELS[status], count, tasks };
}

function totalsOf(all: number, byStatus: Readonly<Record<string, number>>): SprintViewTotals {
  const counts = {} as Record<SprintViewStatus, number>;
  for (const status of SPRINT_VIEW_STATUSES) counts[status] = countOf(byStatus[status], 0);
  return { all, byStatus: counts };
}

function taskOf({ task, project }: SprintBoardTaskInput, status: SprintViewStatus): SprintViewTask {
  const fields = task.fields ?? {};
  const assignee = textOf(fields.assignee);
  return {
    id: task.id,
    ref: textOf(task.ref),
    title: task.title,
    status,
    priority: priorityOf(fields.priority),
    assignee: assignee === null ? null : { name: assignee },
    area: textOf(fields.area),
    project: project ? { ref: textOf(project.ref), title: project.title } : null,
    url: textOf(task.url),
  };
}

function projectOf(project: SprintViewOptions['project']): SprintViewProject | null {
  return project ? { id: project.id, ref: textOf(project.ref), title: project.title } : null;
}

function isStatus(value: string): value is SprintViewStatus {
  return (SPRINT_VIEW_STATUSES as readonly string[]).includes(value);
}

function sprintStatusOf(value: string): SprintViewSprintStatus {
  if ((SPRINT_VIEW_SPRINT_STATUSES as readonly string[]).includes(value)) {
    return value as SprintViewSprintStatus;
  }
  throw new TypeError(`Unknown sprint status "${value}": expected planned, active or completed.`);
}

/** The sprint's label, else from its status. A planned sprint with no label reads as future. */
function labelOf(
  label: string | null | undefined,
  status: SprintViewSprintStatus,
): SprintViewSprintLabel {
  const given = typeof label === 'string' ? label.trim().toLowerCase() : '';
  if ((SPRINT_VIEW_SPRINT_LABELS as readonly string[]).includes(given)) {
    return given as SprintViewSprintLabel;
  }
  if (status === 'active') return 'current';
  return status === 'completed' ? 'done' : 'future';
}

function priorityOf(value: unknown): SprintViewPriority | null {
  return (SPRINT_VIEW_PRIORITIES as readonly unknown[]).includes(value)
    ? (value as SprintViewPriority)
    : null;
}

/** A non-empty string, else null. */
function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function countOf<T>(value: unknown, fallback: T): number | T {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

function isoTimestamp(value: Date | string | undefined): string {
  const date = value === undefined ? new Date() : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('asOf must be a valid date or ISO 8601 timestamp.');
  }
  return date.toISOString();
}
