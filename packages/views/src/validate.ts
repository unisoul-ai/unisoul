import {
  SPRINT_VIEW_EMPTY_REASONS,
  SPRINT_VIEW_PRIORITIES,
  SPRINT_VIEW_SCHEMA_VERSION,
  SPRINT_VIEW_SPRINT_LABELS,
  SPRINT_VIEW_SPRINT_STATUSES,
  SPRINT_VIEW_STATUSES,
  type SprintView,
} from './contract.js';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isStringOrNull = (value: unknown): boolean => value === null || isString(value);
const isCount = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isOneOf = (list: readonly string[], value: unknown): boolean =>
  isString(value) && list.includes(value);

function isSprint(value: unknown): boolean {
  if (value === null) return true;
  return (
    isObject(value) &&
    isString(value.id) &&
    isString(value.name) &&
    isOneOf(SPRINT_VIEW_SPRINT_LABELS, value.label) &&
    isOneOf(SPRINT_VIEW_SPRINT_STATUSES, value.status) &&
    isStringOrNull(value.startsOn) &&
    isStringOrNull(value.endsOn) &&
    isStringOrNull(value.goal)
  );
}

function isProject(value: unknown): boolean {
  if (value === null) return true;
  return (
    isObject(value) && isString(value.id) && isStringOrNull(value.ref) && isString(value.title)
  );
}

function isTask(value: unknown): boolean {
  if (!isObject(value)) return false;
  const { assignee, project } = value;
  return (
    isString(value.id) &&
    isStringOrNull(value.ref) &&
    isString(value.title) &&
    isOneOf(SPRINT_VIEW_STATUSES, value.status) &&
    (value.priority === null || isOneOf(SPRINT_VIEW_PRIORITIES, value.priority)) &&
    (assignee === null || (isObject(assignee) && isString(assignee.name))) &&
    isStringOrNull(value.area) &&
    (project === null ||
      (isObject(project) && isStringOrNull(project.ref) && isString(project.title))) &&
    isStringOrNull(value.url)
  );
}

function isColumn(value: unknown): boolean {
  return (
    isObject(value) &&
    isOneOf(SPRINT_VIEW_STATUSES, value.status) &&
    isString(value.label) &&
    isCount(value.count) &&
    Array.isArray(value.tasks) &&
    value.tasks.every(isTask)
  );
}

function isTotals(value: unknown): boolean {
  if (!isObject(value) || !isCount(value.all) || !isObject(value.byStatus)) return false;
  const { byStatus } = value;
  return SPRINT_VIEW_STATUSES.every((status) => isCount(byStatus[status]));
}

/**
 * True when a value has the shape of a SprintView v1. A structural check for
 * data that crossed a process boundary (a tool result, a message from a host),
 * so a view never renders something else. It checks the fields a board reads
 * and ignores extra ones; the JSON Schema is the full description.
 */
export function isSprintView(value: unknown): value is SprintView {
  if (!isObject(value)) return false;
  if (value.schemaVersion !== SPRINT_VIEW_SCHEMA_VERSION) return false;
  if (!isString(value.asOf) || Number.isNaN(Date.parse(value.asOf))) return false;
  if (!isSprint(value.sprint) || !isProject(value.project)) return false;
  const { columns } = value;
  if (!Array.isArray(columns) || columns.length !== SPRINT_VIEW_STATUSES.length) return false;
  if (!columns.every(isColumn)) return false;
  const statuses = new Set(columns.map((column: Json) => column.status));
  if (statuses.size !== SPRINT_VIEW_STATUSES.length) return false;
  return (
    isTotals(value.totals) &&
    typeof value.truncated === 'boolean' &&
    (value.limit === null || isCount(value.limit)) &&
    (value.emptyReason === null || isOneOf(SPRINT_VIEW_EMPTY_REASONS, value.emptyReason))
  );
}
