/**
 * SprintView v1: the data a read-only sprint board renders. Plain JSON, no
 * dates or classes, so it can travel as an MCP tool result. The JSON Schema in
 * `schema/sprint-view.v1.json` describes the same shape.
 */

export const SPRINT_VIEW_SCHEMA_VERSION = 1;

/**
 * The default board statuses, in board order. Same list and order as
 * `MEMORY_TASK_STATUSES`. A project can define others, which a board carries too.
 */
export const SPRINT_VIEW_STATUSES = [
  'not_started',
  'in_progress',
  'waiting',
  'on_hold',
  'done',
  'archived',
] as const;
export type SprintViewDefaultStatus = (typeof SPRINT_VIEW_STATUSES)[number];
/** A default status, or the key of one a project defines. */
export type SprintViewStatus = SprintViewDefaultStatus | (string & {});

/** What a status means, whatever it is called. Same list as `MEMORY_TASK_STATUS_CATEGORIES`. */
export const SPRINT_VIEW_STATUS_CATEGORIES = ['todo', 'active', 'waiting', 'done'] as const;
export type SprintViewStatusCategory = (typeof SPRINT_VIEW_STATUS_CATEGORIES)[number];

/** The most columns a view carries. */
export const SPRINT_VIEW_COLUMNS_MAX = 24;

/** The column heading for each default status. */
export const SPRINT_VIEW_STATUS_LABELS: Readonly<Record<SprintViewDefaultStatus, string>> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  waiting: 'Waiting',
  on_hold: 'On hold',
  done: 'Done',
  archived: 'Archived',
};

export const SPRINT_VIEW_SPRINT_LABELS = ['current', 'next', 'future', 'done'] as const;
export type SprintViewSprintLabel = (typeof SPRINT_VIEW_SPRINT_LABELS)[number];

export const SPRINT_VIEW_SPRINT_STATUSES = ['planned', 'active', 'completed'] as const;
export type SprintViewSprintStatus = (typeof SPRINT_VIEW_SPRINT_STATUSES)[number];

export const SPRINT_VIEW_PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;
export type SprintViewPriority = (typeof SPRINT_VIEW_PRIORITIES)[number];

export const SPRINT_VIEW_EMPTY_REASONS = ['no_active_sprint', 'sprint_empty', 'not_found'] as const;
export type SprintViewEmptyReason = (typeof SPRINT_VIEW_EMPTY_REASONS)[number];

export interface SprintViewSprint {
  id: string;
  name: string;
  label: SprintViewSprintLabel;
  status: SprintViewSprintStatus;
  /** YYYY-MM-DD */
  startsOn: string | null;
  /** YYYY-MM-DD */
  endsOn: string | null;
  goal: string | null;
}

/** The project the board is filtered to. */
export interface SprintViewProject {
  id: string;
  /** The project record's own ref, e.g. `#12`. Task refs carry the project key (`DEV-12`). */
  ref: string | null;
  title: string;
}

export interface SprintViewTask {
  id: string;
  /** Readable ref, e.g. `DEV-12`. */
  ref: string | null;
  title: string;
  status: SprintViewStatus;
  priority: SprintViewPriority | null;
  assignee: { name: string } | null;
  area: string | null;
  /** The project the task is in, with the project record's own ref (e.g. `#12`). */
  project: { ref: string | null; title: string } | null;
  /** Web link to the task, when the host has one. */
  url: string | null;
}

export interface SprintViewColumn {
  status: SprintViewStatus;
  label: string;
  /** Set for a status a project defines. Left out for a default status. */
  category?: SprintViewStatusCategory;
  /** The project's colour hint, e.g. `info`, `success`, `warning`, `danger` or `neutral`. */
  tone?: string;
  /** Tasks with this status in the whole sprint. Can be more than `tasks.length`. */
  count: number;
  tasks: SprintViewTask[];
}

export interface SprintViewTotals {
  /** Every task in the sprint. */
  all: number;
  /** At least one count per column. */
  byStatus: Record<string, number>;
}

export interface SprintView {
  schemaVersion: typeof SPRINT_VIEW_SCHEMA_VERSION;
  /** ISO 8601 timestamp of when the board was read. */
  asOf: string;
  /** null when there is no sprint to show; `emptyReason` says why. */
  sprint: SprintViewSprint | null;
  project: SprintViewProject | null;
  /** 1 to 24 columns in board order: the default six, or the statuses the board's projects define. */
  columns: SprintViewColumn[];
  totals: SprintViewTotals;
  /** True when the sprint has more tasks than the board carries. */
  truncated: boolean;
  /** The most tasks the board carries, when the host says. */
  limit: number | null;
  emptyReason: SprintViewEmptyReason | null;
}
