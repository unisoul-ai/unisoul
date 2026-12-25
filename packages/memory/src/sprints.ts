/**
 * Project sprints: validation, slugs and counts. Writes live on the store
 * engine so sprint moves share the task revision path; nothing here touches
 * storage.
 */
import { addStatusCount, getStatusCategory } from './statuses.js';
import {
  MEMORY_ARCHIVED_STATUS,
  MEMORY_LIMITS,
  MEMORY_SPRINT_LIMITS,
  MemoryError,
  type MemorySprintLabel,
  type MemorySprintPatch,
  type MemorySprintStatus,
  type MemorySprintStatusFilter,
  type MemoryTaskStatusCategory,
} from './types.js';
import { isValidMemoryDate } from './validate.js';

export { isFinishedTaskStatus } from './statuses.js';

const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

function fail(field: string, message: string): never {
  throw new MemoryError('validation_failed', message, { field });
}

/** "Phase 4: Ship it!" -> "phase-4-ship-it". Falls back to "sprint" when nothing is left. */
export function sprintSlugFromName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MEMORY_SPRINT_LIMITS.slugMax)
    .replace(/-+$/g, '');
  return slug || 'sprint';
}

export function normalizeSprintName(value: unknown): string {
  if (typeof value !== 'string') {
    fail('name', 'name must be text.');
  }
  const name = value.trim();
  if (name.length < 1 || name.length > MEMORY_SPRINT_LIMITS.nameMax) {
    fail('name', `name must be 1 to ${MEMORY_SPRINT_LIMITS.nameMax} characters.`);
  }
  return name;
}

export function normalizeSprintSlug(value: unknown): string {
  if (typeof value !== 'string') {
    fail('slug', 'slug must be text.');
  }
  const slug = value.trim();
  if (!SLUG_PATTERN.test(slug) || slug.length > MEMORY_SPRINT_LIMITS.slugMax) {
    fail(
      'slug',
      `slug must be lowercase letters and digits joined by single hyphens, at most ${MEMORY_SPRINT_LIMITS.slugMax} characters (for example phase-4).`,
    );
  }
  return slug;
}

/** Goal text, or null. Blank clears. */
export function normalizeSprintGoal(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    fail('goal', 'goal must be text.');
  }
  const goal = value.trim();
  if (goal.length > MEMORY_SPRINT_LIMITS.goalMax) {
    fail('goal', `goal must be at most ${MEMORY_SPRINT_LIMITS.goalMax} characters.`);
  }
  return goal || null;
}

export function normalizeSprintDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || !isValidMemoryDate(value.trim())) {
    fail(field, `${field} must be a date in YYYY-MM-DD form.`);
  }
  return value.trim();
}

export function assertSprintDates(startsOn: string | null, endsOn: string | null): void {
  if (startsOn && endsOn && endsOn < startsOn) {
    fail('ends_on', 'ends_on must be on or after starts_on.');
  }
}

export function normalizeSprintPosition(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000) {
    fail('position', 'position must be a whole number from 0 to 1000000.');
  }
  return value;
}

const PATCH_KEYS = ['name', 'slug', 'goal', 'starts_on', 'ends_on', 'position'] as const;

/**
 * A sprint_update patch at the tool boundary (snake_case) to the store patch.
 * Unknown keys are rejected; null clears goal and dates.
 */
export function sprintPatchFromArgs(patch: unknown): MemorySprintPatch {
  if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
    fail('patch', 'patch must be an object.');
  }
  const raw = patch as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!(PATCH_KEYS as readonly string[]).includes(key)) {
      fail(`patch.${key}`, `patch.${key} cannot be changed. Allowed: ${PATCH_KEYS.join(', ')}.`);
    }
  }
  const out: MemorySprintPatch = {};
  if (raw.name !== undefined) out.name = raw.name as string;
  if (raw.slug !== undefined) out.slug = raw.slug as string;
  if (raw.goal !== undefined) out.goal = raw.goal as string | null;
  if (raw.starts_on !== undefined) out.startsOn = raw.starts_on as string | null;
  if (raw.ends_on !== undefined) out.endsOn = raw.ends_on as string | null;
  if (raw.position !== undefined) out.position = raw.position as number;
  if (Object.keys(out).length === 0) {
    fail('patch', `patch is empty: change at least one of ${PATCH_KEYS.join(', ')}.`);
  }
  return out;
}

/** The reason stored on a task moved by completion. */
export function sprintCompletedReason(name: string): string {
  return `Sprint ${name} completed`.slice(0, MEMORY_LIMITS.reasonMax);
}

/** The reason stored on a task moved to the backlog when its planned sprint is archived. */
export function sprintArchivedReason(name: string, reason: string): string {
  return `Sprint ${name} archived: ${reason}`.slice(0, MEMORY_LIMITS.reasonMax);
}

/**
 * Live counts from (status, count) rows. `category` is the status's category in
 * the tasks' project (`getStatusCategory`); without it the default statuses
 * decide. A status with different categories in two projects takes a row each.
 */
export function sprintCounts(
  rows: Array<{ status: string; count: number; category?: MemoryTaskStatusCategory | null }>,
): {
  total: number;
  done: number;
  unfinished: number;
  byStatus: Record<string, number>;
} {
  const byStatus: Record<string, number> = {};
  let total = 0;
  let done = 0;
  let unfinished = 0;
  for (const row of rows) {
    const count = Number(row.count);
    addStatusCount(byStatus, row.status, count);
    total += count;
    if (row.status === MEMORY_ARCHIVED_STATUS) continue;
    const category = row.category === undefined ? getStatusCategory(row.status) : row.category;
    if (category === 'done') done += count;
    else unfinished += count;
  }
  return { total, done, unfinished, byStatus };
}

/**
 * The label for a sprint: active is Current, completed is Done, the first
 * planned sprint by position (in the same project, or among workspace sprints)
 * is Next and later planned sprints are Future.
 */
export function memorySprintLabel(
  status: MemorySprintStatus,
  isFirstPlanned: boolean,
): MemorySprintLabel {
  if (status === 'active') return 'Current';
  if (status === 'completed') return 'Done';
  return isFirstPlanned ? 'Next' : 'Future';
}

/** A read filter value (planned, active, completed, current, next, future, done) or null if unknown. */
export function parseSprintStatusFilter(value: string): MemorySprintStatusFilter | null {
  const text = value.trim().toLowerCase();
  const known = ['planned', 'active', 'completed', 'current', 'next', 'future', 'done'];
  return known.includes(text) ? (text as MemorySprintStatusFilter) : null;
}

/** True when a sprint with this status and label passes the filter. */
export function sprintMatchesStatusFilter(
  status: MemorySprintStatus,
  label: MemorySprintLabel,
  filter: MemorySprintStatusFilter,
): boolean {
  switch (filter) {
    case 'current':
    case 'active':
      return status === 'active';
    case 'done':
    case 'completed':
      return status === 'completed';
    case 'next':
      return label === 'Next';
    case 'future':
      return label === 'Future';
    default:
      return status === 'planned';
  }
}

/** The reason stored on a task moved by sprint_merge. */
export function sprintMergedReason(source: string, target: string, reason: string | null): string {
  return `Sprint ${source} merged into ${target}${reason ? `: ${reason}` : ''}`.slice(
    0,
    MEMORY_LIMITS.reasonMax,
  );
}
