/**
 * Pure validation for Agent memory changes. No storage imports, so any store
 * or server can run it before a write.
 */
import { containsSecret } from '@unisoul-ai/knowledge';
import {
  MEMORY_ARCHIVED_STATUS,
  MEMORY_DEFAULT_STATUS,
  MEMORY_DEFAULT_TASK_PRIORITY,
  MEMORY_FIELD_KEYS,
  MEMORY_LIMITS,
  MEMORY_LINK_TYPES,
  MEMORY_RECORD_TYPES,
  MEMORY_STATUSES_BY_TYPE,
  MEMORY_TASK_PRIORITIES,
  MemoryError,
  type MemoryActor,
  type MemoryCreateChange,
  type MemoryFields,
  type MemoryLinkType,
  type MemoryRecordContent,
  type MemoryRecordType,
  type MemoryUpdatePatch,
} from './types.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function fail(field: string, message: string): never {
  throw new MemoryError('validation_failed', message, { field });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isMemoryRecordType(value: unknown): value is MemoryRecordType {
  return typeof value === 'string' && (MEMORY_RECORD_TYPES as readonly string[]).includes(value);
}

export function isMemoryLinkType(value: unknown): value is MemoryLinkType {
  return typeof value === 'string' && (MEMORY_LINK_TYPES as readonly string[]).includes(value);
}

/** Lower-cased uuid, or validation_failed naming the field. */
export function normalizeMemoryId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    fail(field, `${field} must be a record id (uuid).`);
  }
  return value.toLowerCase();
}

export function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string') {
    fail('title', 'title must be text.');
  }
  const title = value.trim();
  if (title.length < 1 || title.length > MEMORY_LIMITS.titleMax) {
    fail('title', `title must be 1 to ${MEMORY_LIMITS.titleMax} characters.`);
  }
  return title;
}

export function normalizeBody(value: unknown): string {
  if (value === undefined) {
    return '';
  }
  if (typeof value !== 'string') {
    fail('body', 'body must be Markdown text.');
  }
  if (value.length > MEMORY_LIMITS.bodyMax) {
    fail('body', `body must be at most ${MEMORY_LIMITS.bodyMax} characters.`);
  }
  return value;
}

/** Lower-case, trim, de-duplicate. 1 to 40 chars each, at most 20. */
export function normalizeTags(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    fail('tags', 'tags must be a list of text.');
  }
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') {
      fail('tags', 'tags must be a list of text.');
    }
    const tag = raw.trim().toLowerCase();
    if (tag.length < 1 || tag.length > MEMORY_LIMITS.tagMax) {
      fail('tags', `each tag must be 1 to ${MEMORY_LIMITS.tagMax} characters.`);
    }
    if (!out.includes(tag)) {
      out.push(tag);
    }
  }
  if (out.length > MEMORY_LIMITS.tagsMax) {
    fail('tags', `at most ${MEMORY_LIMITS.tagsMax} tags.`);
  }
  return out;
}

/**
 * Status for a type, defaulting when omitted. `archived` is never set
 * directly: archive and unarchive own it so archived_at and status agree.
 */
export function normalizeStatus(type: MemoryRecordType, value: unknown): string {
  if (value === undefined || value === null) {
    return MEMORY_DEFAULT_STATUS[type];
  }
  const allowed = MEMORY_STATUSES_BY_TYPE[type];
  if (typeof value !== 'string' || !allowed.includes(value)) {
    fail('status', `status for a ${type} must be one of: ${allowed.join(', ')}.`);
  }
  if (value === MEMORY_ARCHIVED_STATUS) {
    fail('status', `status "archived" is set by archiving the ${type}, not by an update.`);
  }
  return value;
}

export function isValidMemoryDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

const DATETIME_PATTERN =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-](\d{2}):(\d{2}))$/;

export const MEMORY_UPDATED_SINCE_FORMS =
  'a date (YYYY-MM-DD, read as 00:00 UTC) or a date and time with Z or an offset (for example 2026-12-11T09:30:00Z or 2026-12-11T09:30:00+10:00)';

/**
 * Parse a search `updated_since` value. Accepts YYYY-MM-DD (00:00:00Z) or an
 * ISO 8601 datetime with Z or an offset. Impossible dates and times are rejected.
 * Returns a string that `Date.parse` and SQL engines read as an absolute instant.
 */
export function normalizeUpdatedSince(value: unknown, field = 'updated_since'): string {
  const reject = (): never => fail(field, `${field} must be ${MEMORY_UPDATED_SINCE_FORMS}.`);
  if (typeof value !== 'string') {
    return reject();
  }
  const text = value.trim();
  if (isValidMemoryDate(text)) {
    return `${text}T00:00:00Z`;
  }
  const match = DATETIME_PATTERN.exec(text);
  if (!match || !isValidMemoryDate(match[1]!)) {
    return reject();
  }
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = match[4] === undefined ? 0 : Number(match[4]);
  if (hour > 23 || minute > 59 || second > 59) {
    return reject();
  }
  if (match[6] !== 'Z' && (Number(match[7]) > 14 || Number(match[8]) > 59)) {
    return reject();
  }
  return text;
}

/** A search filter on task free text (assignee, area): trimmed, 1 to max characters. */
export function normalizeTaskTextFilter(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') {
    fail(field, `${field} must be text.`);
  }
  const text = value.trim();
  if (text.length < 1 || text.length > max) {
    fail(field, `${field} must be 1 to ${max} characters.`);
  }
  return text;
}

function freeText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') {
    fail(`fields.${field}`, `fields.${field} must be text.`);
  }
  const text = value.trim();
  if (text.length < 1 || text.length > max) {
    fail(`fields.${field}`, `fields.${field} must be 1 to ${max} characters.`);
  }
  return text;
}

function fieldValue(type: MemoryRecordType, key: string, value: unknown): unknown {
  if (type === 'task') {
    switch (key) {
      case 'priority':
        if (
          typeof value !== 'string' ||
          !(MEMORY_TASK_PRIORITIES as readonly string[]).includes(value)
        ) {
          fail(
            'fields.priority',
            `fields.priority must be one of: ${MEMORY_TASK_PRIORITIES.join(', ')}.`,
          );
        }
        return value;
      case 'area':
        return freeText(value, 'area', MEMORY_LIMITS.areaMax);
      case 'assignee':
        return freeText(value, 'assignee', MEMORY_LIMITS.assigneeMax);
      case 'due':
        if (typeof value !== 'string' || !isValidMemoryDate(value)) {
          fail('fields.due', 'fields.due must be a date in YYYY-MM-DD form.');
        }
        return value;
      case 'order':
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          fail('fields.order', 'fields.order must be a finite number.');
        }
        return value;
    }
  }
  if (type === 'decision' && key === 'decided_on') {
    if (typeof value !== 'string' || !isValidMemoryDate(value)) {
      fail('fields.decided_on', 'fields.decided_on must be a date in YYYY-MM-DD form.');
    }
    return value;
  }
  return fail(`fields.${key}`, `fields.${key} is not a field of a ${type}.`);
}

function assertKnownKeys(type: MemoryRecordType, fields: Record<string, unknown>): void {
  const allowed = MEMORY_FIELD_KEYS[type];
  for (const key of Object.keys(fields)) {
    if (!allowed.includes(key)) {
      fail(
        `fields.${key}`,
        allowed.length === 0
          ? `a ${type} has no fields; remove fields.${key}.`
          : `fields.${key} is not a field of a ${type}. Allowed: ${allowed.join(', ')}.`,
      );
    }
  }
}

function withDefaults(type: MemoryRecordType, fields: MemoryFields): MemoryFields {
  if (type === 'task' && fields.priority === undefined) {
    return { ...fields, priority: MEMORY_DEFAULT_TASK_PRIORITY };
  }
  return fields;
}

/** Validated `fields` for a new record, with defaults applied. */
export function normalizeFields(type: MemoryRecordType, value: unknown): MemoryFields {
  if (value === undefined || value === null) {
    return withDefaults(type, {});
  }
  if (!isPlainObject(value)) {
    fail('fields', 'fields must be an object.');
  }
  assertKnownKeys(type, value);
  const out: MemoryFields = {};
  for (const [key, raw] of Object.entries(value)) {
    if (raw === undefined || raw === null) {
      continue;
    }
    out[key] = fieldValue(type, key, raw);
  }
  return withDefaults(type, out);
}

/** Merge a fields patch into existing fields. `null` clears an optional field. */
export function mergeFieldsPatch(
  type: MemoryRecordType,
  existing: MemoryFields,
  patch: unknown,
): MemoryFields {
  if (!isPlainObject(patch)) {
    fail('fields', 'fields must be an object.');
  }
  assertKnownKeys(type, patch);
  const out: MemoryFields = { ...existing };
  for (const [key, raw] of Object.entries(patch)) {
    if (raw === undefined) {
      continue;
    }
    if (raw === null) {
      delete out[key];
      continue;
    }
    out[key] = fieldValue(type, key, raw);
  }
  return withDefaults(type, out);
}

export function normalizeReason(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null) {
    if (required) {
      fail('reason', 'reason is required: say why in 1 to 500 characters.');
    }
    return null;
  }
  if (typeof value !== 'string') {
    fail('reason', 'reason must be text.');
  }
  const reason = value.trim();
  if (reason.length === 0) {
    if (required) {
      fail('reason', 'reason is required: say why in 1 to 500 characters.');
    }
    return null;
  }
  if (reason.length > MEMORY_LIMITS.reasonMax) {
    fail('reason', `reason must be at most ${MEMORY_LIMITS.reasonMax} characters.`);
  }
  return reason;
}

export function normalizeExpectedRevision(value: unknown, required: boolean): number | null {
  if (value === undefined || value === null) {
    if (required) {
      fail('expectedRevision', 'expectedRevision is required: pass the revision you last read.');
    }
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    fail('expectedRevision', 'expectedRevision must be a whole number of 1 or more.');
  }
  return value;
}

export interface NormalizedActor {
  agentConnectionId: string | null;
  name: string;
  client: string | null;
  userId: string | null;
}

export function normalizeActor(actor: MemoryActor | undefined): NormalizedActor {
  if (!actor || typeof actor.name !== 'string' || actor.name.trim().length === 0) {
    fail('actor.name', 'actor.name is required.');
  }
  const name = actor.name.trim();
  if (name.length > MEMORY_LIMITS.actorNameMax) {
    fail('actor.name', `actor.name must be at most ${MEMORY_LIMITS.actorNameMax} characters.`);
  }
  let client: string | null = null;
  if (actor.client !== undefined && actor.client !== null) {
    if (typeof actor.client !== 'string') {
      fail('actor.client', 'actor.client must be text.');
    }
    client = actor.client.trim() || null;
    if (client && client.length > MEMORY_LIMITS.clientMax) {
      fail('actor.client', `actor.client must be at most ${MEMORY_LIMITS.clientMax} characters.`);
    }
  }
  const agentConnectionId =
    actor.agentConnectionId === undefined || actor.agentConnectionId === null
      ? null
      : normalizeMemoryId(actor.agentConnectionId, 'actor.agentConnectionId');
  const userId =
    actor.userId === undefined || actor.userId === null
      ? null
      : normalizeMemoryId(actor.userId, 'actor.userId');
  return { agentConnectionId, name, client, userId };
}

/** Secrets and credentials only; business data and internal URLs are allowed. */
export function assertNoSecrets(
  content: Pick<MemoryRecordContent, 'title' | 'body' | 'tags'>,
): void {
  const parts: Array<[string, string]> = [
    ['title', content.title],
    ['body', content.body],
    ['tags', content.tags.join('\n')],
  ];
  for (const [field, text] of parts) {
    if (text && containsSecret(text)) {
      throw new MemoryError(
        'secret_detected',
        `The ${field} looks like it contains a secret or credential. Remove it and try again; memory never stores secrets.`,
        { field },
      );
    }
  }
}

/** Full validation of a create change. Returns the stored content. */
export function validateCreate(change: MemoryCreateChange): MemoryRecordContent {
  if (!isMemoryRecordType(change.type)) {
    fail('type', `type must be one of: ${MEMORY_RECORD_TYPES.join(', ')}.`);
  }
  const type = change.type;
  const content: MemoryRecordContent = {
    type,
    title: normalizeTitle(change.title),
    body: normalizeBody(change.body),
    tags: normalizeTags(change.tags),
    status: normalizeStatus(type, change.status),
    fields: normalizeFields(type, change.fields),
  };
  assertNoSecrets(content);
  return content;
}

/** Shape checks for an update patch that need no stored record. */
export function assertUpdatePatchShape(patch: unknown): asserts patch is MemoryUpdatePatch {
  if (!isPlainObject(patch)) {
    fail('patch', 'patch must be an object.');
  }
  const allowed = ['title', 'body', 'tags', 'status', 'fields'];
  for (const key of Object.keys(patch)) {
    if (!allowed.includes(key)) {
      fail(`patch.${key}`, `patch.${key} cannot be changed. Allowed: ${allowed.join(', ')}.`);
    }
  }
  if (Object.values(patch).every((value) => value === undefined)) {
    fail('patch', 'patch is empty: change at least one of title, body, tags, status or fields.');
  }
}

/** Apply an update patch to the current content. The type never changes. */
export function applyUpdatePatch(
  current: MemoryRecordContent,
  patch: MemoryUpdatePatch,
): MemoryRecordContent {
  assertUpdatePatchShape(patch);
  const type = current.type;
  const next: MemoryRecordContent = {
    type,
    title: patch.title === undefined ? current.title : normalizeTitle(patch.title),
    body: patch.body === undefined ? current.body : normalizeBody(patch.body),
    tags: patch.tags === undefined ? current.tags : normalizeTags(patch.tags),
    status: patch.status === undefined ? current.status : normalizeStatus(type, patch.status),
    fields:
      patch.fields === undefined
        ? current.fields
        : mergeFieldsPatch(type, current.fields, patch.fields),
  };
  assertNoSecrets(next);
  return next;
}
