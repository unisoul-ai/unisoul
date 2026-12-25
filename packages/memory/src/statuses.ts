/**
 * Task statuses per project. A project can define its own in `fields.statuses`;
 * a project that does not, and a task with no project, use the defaults. Every
 * rule about which statuses a task can have, what they mean and how they line
 * up on a board is here, so every store shares it. Nothing here touches storage.
 *
 * `archived` belongs to the system: archive sets it, unarchive clears it, and no
 * project can define it.
 */
import {
  MEMORY_ARCHIVED_STATUS,
  MEMORY_LIMITS,
  MEMORY_TASK_STATUS_CATEGORIES,
  MemoryError,
  type MemoryStatusColumn,
  type MemoryTaskStatusCategory,
  type MemoryTaskStatusDefinition,
} from './types.js';

/** What a project that sets no statuses uses, in board order. `archived` is not in the list. */
export const MEMORY_DEFAULT_TASK_STATUS_DEFINITIONS: readonly MemoryTaskStatusDefinition[] = [
  { key: 'not_started', label: 'Not started', category: 'todo' },
  { key: 'in_progress', label: 'In progress', category: 'active' },
  { key: 'waiting', label: 'Waiting', category: 'waiting' },
  { key: 'on_hold', label: 'On hold', category: 'waiting' },
  { key: 'done', label: 'Done', category: 'done' },
];

/**
 * The part of a project record these helpers read. `null` or `undefined` means
 * no project, which uses the defaults.
 */
export type MemoryStatusProject =
  { readonly fields?: Readonly<Record<string, unknown>> | null } | null | undefined;

/** Words joined by single underscores, so no key can be `__proto__`. */
const STATUS_KEY_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const STATUS_ENTRY_KEYS = ['key', 'label', 'category', 'tone'];

function fail(message: string): never {
  throw new MemoryError('validation_failed', message, { field: 'fields.statuses' });
}

function shortText(value: unknown, name: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length < 1 || text.length > max) {
    fail(`${name} must be text of 1 to ${max} characters.`);
  }
  return text;
}

/** Validated `fields.statuses` for a project. */
export function normalizeProjectStatuses(value: unknown): MemoryTaskStatusDefinition[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MEMORY_LIMITS.statusesMax) {
    fail(
      `fields.statuses must list 1 to ${MEMORY_LIMITS.statusesMax} statuses. Set it to null to use the default statuses.`,
    );
  }
  const seen = new Set<string>();
  return Array.from(value as unknown[], (raw, index) => {
    const at = `fields.statuses[${index}]`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      fail(`${at} must be an object with key, label and category.`);
    }
    const entry = raw as Record<string, unknown>;
    const extra = Object.keys(entry).find((name) => !STATUS_ENTRY_KEYS.includes(name));
    if (extra !== undefined) {
      fail(`${at}.${extra} is not allowed. Use ${STATUS_ENTRY_KEYS.join(', ')}.`);
    }
    const { key, category } = entry;
    if (
      typeof key !== 'string' ||
      key.length > MEMORY_LIMITS.statusKeyMax ||
      !STATUS_KEY_PATTERN.test(key)
    ) {
      fail(
        `${at}.key must be lowercase letters and digits joined by single underscores, at most ${MEMORY_LIMITS.statusKeyMax} characters (for example followed_up).`,
      );
    }
    if (key === MEMORY_ARCHIVED_STATUS) {
      fail(`${at}.key cannot be "archived": every project has it, and archiving a task sets it.`);
    }
    if (seen.has(key)) fail(`${at}.key "${key}" is already used. Status keys must be unique.`);
    seen.add(key);
    if (!(MEMORY_TASK_STATUS_CATEGORIES as readonly unknown[]).includes(category)) {
      fail(`${at}.category must be one of: ${MEMORY_TASK_STATUS_CATEGORIES.join(', ')}.`);
    }
    return {
      key,
      label: shortText(entry.label, `${at}.label`, MEMORY_LIMITS.statusLabelMax),
      category: category as MemoryTaskStatusCategory,
      ...(entry.tone === undefined || entry.tone === null
        ? {}
        : { tone: shortText(entry.tone, `${at}.tone`, MEMORY_LIMITS.statusToneMax) }),
    };
  });
}

/** True when the project defines its own statuses. */
export function hasCustomStatuses(project: MemoryStatusProject): boolean {
  const statuses = project?.fields?.statuses;
  return Array.isArray(statuses) && statuses.length > 0;
}

/** The project's statuses in board order, without `archived`. */
export function resolveProjectStatuses(
  project: MemoryStatusProject,
): readonly MemoryTaskStatusDefinition[] {
  return hasCustomStatuses(project)
    ? (project!.fields!.statuses as MemoryTaskStatusDefinition[])
    : MEMORY_DEFAULT_TASK_STATUS_DEFINITIONS;
}

/** Every status a task of the project can hold, in board order, `archived` last. */
export function allowedTaskStatuses(project: MemoryStatusProject): string[] {
  return [...resolveProjectStatuses(project).map(({ key }) => key), MEMORY_ARCHIVED_STATUS];
}

/**
 * What a status means in the project, or null for `archived` and for a status
 * nobody defines. A default status the project left out keeps its default
 * category; the store never writes one, so this only matters for foreign data.
 */
export function getStatusCategory(
  status: string,
  project?: MemoryStatusProject,
): MemoryTaskStatusCategory | null {
  const named = ({ key }: MemoryTaskStatusDefinition) => key === status;
  return (
    (
      resolveProjectStatuses(project).find(named) ??
      MEMORY_DEFAULT_TASK_STATUS_DEFINITIONS.find(named)
    )?.category ?? null
  );
}

/** Finished: archived, or in the `done` category of the task's project. */
export function isFinishedTaskStatus(status: string, project?: MemoryStatusProject): boolean {
  return status === MEMORY_ARCHIVED_STATUS || getStatusCategory(status, project) === 'done';
}

/** The status of a new task: the project's first `todo` status, else its first status. */
export function defaultTaskStatusForProject(project?: MemoryStatusProject): string {
  const statuses = resolveProjectStatuses(project);
  return (statuses.find(({ category }) => category === 'todo') ?? statuses[0]!).key;
}

const ARCHIVED_COLUMN: MemoryStatusColumn = { status: MEMORY_ARCHIVED_STATUS, label: 'Archived' };

function columnOf({ key, ...rest }: MemoryTaskStatusDefinition): MemoryStatusColumn {
  return { status: key, ...rest };
}

/** One project's board columns: its statuses in order, then `archived`. */
export function projectStatusColumns(project: MemoryStatusProject): MemoryStatusColumn[] {
  return [...resolveProjectStatuses(project).map(columnOf), ARCHIVED_COLUMN];
}

/**
 * Board columns for tasks of several projects: the default statuses, then each
 * project's own in the order the projects are given, then `archived`. Projects
 * that share a key share the column; the first to define it names it, and the
 * defaults come first.
 */
export function mergeStatusColumns(projects: Iterable<MemoryStatusProject>): MemoryStatusColumn[] {
  const columns = new Map<string, MemoryStatusColumn>();
  for (const project of [null, ...projects]) {
    for (const status of resolveProjectStatuses(project)) {
      if (!columns.has(status.key)) columns.set(status.key, columnOf(status));
    }
  }
  return [...columns.values(), ARCHIVED_COLUMN];
}

/** Adds `count` under `status`, safely for a status named like an Object member. */
export function addStatusCount(
  counts: Record<string, number>,
  status: string,
  count: number,
): void {
  counts[status] = (Object.hasOwn(counts, status) ? counts[status]! : 0) + count;
}
