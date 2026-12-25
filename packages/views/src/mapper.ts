import {
  SPRINT_VIEW_COLUMNS_MAX,
  SPRINT_VIEW_PRIORITIES,
  SPRINT_VIEW_SCHEMA_VERSION,
  SPRINT_VIEW_SPRINT_LABELS,
  SPRINT_VIEW_SPRINT_STATUSES,
  SPRINT_VIEW_STATUS_CATEGORIES,
  SPRINT_VIEW_STATUSES,
  SPRINT_VIEW_STATUS_LABELS,
  type SprintView,
  type SprintViewColumn,
  type SprintViewDefaultStatus,
  type SprintViewPriority,
  type SprintViewProject,
  type SprintViewSprintLabel,
  type SprintViewSprintStatus,
  type SprintViewStatusCategory,
  type SprintViewTask,
} from './contract.js';

/**
 * The board a host hands to `toSprintView`. Structural on purpose: a
 * `MemoryBoard` from `@unisoul-ai/memory` fits as it is, and so does any host
 * object with these fields. Fields not listed here are never read.
 */
export interface SprintBoardInput {
  sprint: SprintBoardSprintInput;
  /** When any column has a `label`, the columns are used as given, in this order. */
  columns: ReadonlyArray<SprintBoardColumnInput>;
  /** True when the sprint has more tasks than `columns` carries. */
  tasksTruncated: boolean;
}

export interface SprintBoardColumnInput {
  status: string;
  /** The column heading. Default: the default status's label, else the status in words. */
  label?: string | null;
  /** todo, active, waiting or done. */
  category?: string | null;
  tone?: string | null;
  tasks: ReadonlyArray<SprintBoardTaskInput>;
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
 *
 * Columns with labels (a `MemoryBoard` has them) keep their order. Columns
 * without come out as the six default statuses in board order, then any others,
 * then `archived`. No task is dropped: a status this package does not know gets
 * a column of its own, and past 24 columns the last ones share one.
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
      columns: SPRINT_VIEW_STATUSES.map((status) => columnOf({ status, tasks: [] }, {})),
      totals: { all: 0, byStatus: zeroCounts() },
      truncated: false,
      emptyReason: options.missing ?? 'no_active_sprint',
    };
  }

  const { sprint } = board;
  const { byStatus } = sprint.counts;
  const all = arrange(board.columns).map((input) => columnOf(input, byStatus));
  const { columns, folded } = foldColumns(all);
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
    columns,
    totals: {
      all: total,
      // Statuses with no column (another project's, on a filtered board) still count.
      byStatus: Object.fromEntries([
        ...Object.entries(byStatus)
          .filter(([status]) => !folded.has(status))
          .map(([status, count]) => [status, countOf(count, 0)] as const),
        ...columns.map(({ status, count }) => [status, count] as const),
      ]),
    },
    truncated: board.tasksTruncated === true,
    emptyReason: total === 0 ? 'sprint_empty' : null,
  };
}

const zeroCounts = (): Record<string, number> =>
  Object.fromEntries(SPRINT_VIEW_STATUSES.map((status) => [status, 0]));

/** The board's columns, one per status, in the order the view shows them. */
function arrange(given: readonly SprintBoardColumnInput[]): SprintBoardColumnInput[] {
  const byStatus = new Map<string, SprintBoardColumnInput>();
  const labelled = given.some(({ label }) => textOf(label) !== null);
  if (!labelled) {
    for (const status of SPRINT_VIEW_STATUSES) byStatus.set(status, { status, tasks: [] });
  }
  for (const input of given) {
    const seen = byStatus.get(input.status);
    byStatus.set(
      input.status,
      seen ? { ...input, ...seen, tasks: [...seen.tasks, ...input.tasks] } : input,
    );
  }
  const archived = byStatus.get('archived');
  if (!labelled && archived) {
    byStatus.delete('archived');
    byStatus.set('archived', archived);
  }
  return [...byStatus.values()];
}

function columnOf(
  { status, tasks, ...given }: SprintBoardColumnInput,
  counts: Readonly<Record<string, number>>,
): SprintViewColumn {
  const known = isDefaultStatus(status) ? SPRINT_VIEW_STATUS_LABELS[status] : null;
  const label = textOf(given.label) ?? known ?? wordsOf(status);
  const category = categoryOf(given.category);
  const tone = textOf(given.tone);
  // A default column carries neither, so default boards look as they always have.
  const standard = label === known && tone === null && category === DEFAULT_CATEGORIES[status];
  const count = Object.hasOwn(counts, status) ? counts[status] : undefined;
  return {
    status,
    label,
    ...(category !== null && !standard ? { category } : {}),
    ...(tone !== null ? { tone } : {}),
    count: countOf(count, tasks.length),
    tasks: tasks.map((entry) => taskOf(entry, status)),
  };
}

const DEFAULT_CATEGORIES: Readonly<Record<string, SprintViewStatusCategory | undefined>> = {
  not_started: 'todo',
  in_progress: 'active',
  waiting: 'waiting',
  on_hold: 'waiting',
  done: 'done',
};

/**
 * At most `SPRINT_VIEW_COLUMNS_MAX` columns. A workspace sprint over many projects
 * can have more: columns with no tasks go first, from the end, then the last
 * ones left share an "Other" column. `archived` stays last. `folded` holds the
 * statuses that column stands for; its count covers them.
 */
function foldColumns(all: SprintViewColumn[]): {
  columns: SprintViewColumn[];
  folded: ReadonlySet<string>;
} {
  let excess = all.length - SPRINT_VIEW_COLUMNS_MAX;
  if (excess <= 0) return { columns: all, folded: new Set() };
  const kept = all
    .reduceRight<SprintViewColumn[]>((list, item) => {
      const empty = item.count === 0 && item.tasks.length === 0;
      if (excess > 0 && empty && !isDefaultStatus(item.status)) excess -= 1;
      else list.push(item);
      return list;
    }, [])
    .reverse();
  if (kept.length <= SPRINT_VIEW_COLUMNS_MAX) return { columns: kept, folded: new Set() };
  const last = kept.at(-1)!.status === 'archived' ? kept.splice(-1) : [];
  const rest = kept.splice(SPRINT_VIEW_COLUMNS_MAX - 1 - last.length);
  let status = 'other';
  while (all.some((item) => item.status === status)) status += '_';
  const other: SprintViewColumn = {
    status,
    label: 'Other',
    count: rest.reduce((sum, item) => sum + item.count, 0),
    // Each task keeps its own status.
    tasks: rest.flatMap((item) => item.tasks),
  };
  return {
    columns: [...kept, other, ...last],
    folded: new Set(rest.map((item) => item.status)),
  };
}

function taskOf({ task, project }: SprintBoardTaskInput, status: string): SprintViewTask {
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

function isDefaultStatus(value: string): value is SprintViewDefaultStatus {
  return (SPRINT_VIEW_STATUSES as readonly string[]).includes(value);
}

function categoryOf(value: unknown): SprintViewStatusCategory | null {
  return (SPRINT_VIEW_STATUS_CATEGORIES as readonly unknown[]).includes(value)
    ? (value as SprintViewStatusCategory)
    : null;
}

/** `followed_up` as `Followed up`. */
function wordsOf(status: string): string {
  const words = status.replaceAll('_', ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : status;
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
