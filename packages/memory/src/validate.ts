/**
 * Pure validation for Agent memory changes. No storage imports, so any store
 * or server can run it before a write.
 */
import { containsSecret } from '@unisoul-ai/knowledge';
import {
  allowedTaskStatuses,
  defaultTaskStatusForProject,
  hasCustomStatuses,
  normalizeProjectStatuses,
  type MemoryStatusProject,
} from './statuses.js';
import {
  MEMORY_ARCHIVED_STATUS,
  MEMORY_DEFAULT_STATUS,
  MEMORY_FIELD_KEYS,
  MEMORY_SPACES,
  MEMORY_LIMITS,
  MEMORY_LINK_TYPES,
  MEMORY_PROJECT_KEY_PATTERN,
  MEMORY_RECORD_TYPES,
  MEMORY_STATUSES_BY_TYPE,
  MEMORY_TASK_PRIORITIES,
  MemoryError,
  type MemoryActor,
  type MemoryAssigneeInput,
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

/**
 * A record reference: a uuid, a number from `KEY-12`, `#12` or `12`, or a
 * project key written in capitals (`DEV`).
 */
export type MemoryRecordRef =
  { id: string } | { number: number; key: string | null } | { projectKey: string };

const REF_PATTERN = /^([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,9})$/;
const NUMBER_PATTERN = /^#?(\d{1,9})$/;
/** A project key alone must be in capitals, so a stray word is not read as a key. */
const PROJECT_KEY_REF_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/;

/** True when `value` reads as a readable ref (KEY-12 or #12), not a uuid or a bare number. */
export function looksLikeMemoryRef(value: string): boolean {
  const text = value.trim();
  return REF_PATTERN.test(text) || /^#\d{1,9}$/.test(text);
}

/**
 * Parse an id argument that may be a uuid, `KEY-n`, `#n`, `n` (a string or a
 * whole number) or a project key in capitals. The key in `KEY-n` is informational: numbers are unique per
 * workspace, so a task moved to another project still resolves by number.
 */
export function parseMemoryRecordRef(value: unknown, field: string): MemoryRecordRef {
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 1) return { number: value, key: null };
  } else if (typeof value === 'string') {
    const text = value.trim();
    if (UUID_PATTERN.test(text)) return { id: text.toLowerCase() };
    const ref = REF_PATTERN.exec(text);
    if (ref && Number(ref[2]) >= 1) return { number: Number(ref[2]), key: ref[1]!.toUpperCase() };
    const plain = NUMBER_PATTERN.exec(text);
    if (plain && Number(plain[1]) >= 1) return { number: Number(plain[1]), key: null };
    if (PROJECT_KEY_REF_PATTERN.test(text)) return { projectKey: text };
  }
  return fail(
    field,
    `${field} must be a record id (uuid), a ref like DEV-12, #12 or 12, or a project key.`,
  );
}

/** A project key: upper-cased, then 1 upper-case letter and 1 to 5 letters or digits. */
export function normalizeProjectKey(value: unknown, field = 'key'): string {
  if (typeof value !== 'string') {
    fail(field, `${field} must be text.`);
  }
  const key = value.trim().toUpperCase();
  if (!MEMORY_PROJECT_KEY_PATTERN.test(key)) {
    fail(
      field,
      `${field} must be 2 to 6 letters or digits starting with a letter, for example DEV or WEB2.`,
    );
  }
  return key;
}

/**
 * A key from a project title: the initials of its words when there are two or
 * more (Website relaunch -> WR, up to 6), else the first three characters of
 * the one word (Development -> DEV). Leading digits are dropped; anything
 * shorter than 2 characters falls back to PRJ. The same rule as the hosted
 * service, so a project gets the same key in both.
 */
export function deriveProjectKey(title: string): string {
  const words = title
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toUpperCase()
    .split(' ')
    .filter(Boolean);
  if (words.length === 0) return 'PRJ';
  let key =
    words.length === 1
      ? words[0]!.slice(0, 3)
      : words
          .map((word) => word[0])
          .join('')
          .slice(0, 6);
  key = key.replace(/^[0-9]+/, '');
  return MEMORY_PROJECT_KEY_PATTERN.test(key) ? key : 'PRJ';
}

/** `base` if free, else base2, base3, ... trimmed so the result stays 6 characters or fewer. */
export function dedupeProjectKey(base: string, taken: (key: string) => boolean): string {
  if (!taken(base)) return base;
  for (let n = 2; n < 1_000_000; n += 1) {
    const suffix = String(n);
    const candidate = `${base.slice(0, 6 - suffix.length)}${suffix}`;
    if (MEMORY_PROJECT_KEY_PATTERN.test(candidate) && !taken(candidate)) return candidate;
  }
  return fail('key', 'Could not find a free project key.');
}

/** A normalised assignee write: a link, text, or nobody. */
export type NormalizedAssignee =
  | { kind: 'member'; id: string; name: string | null }
  | { kind: 'agent'; id: string; name: string | null }
  | { kind: 'text'; name: string }
  | { kind: 'none' };

const AGENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function assigneeName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail('assignee.name', 'assignee.name must be text.');
  const name = value.trim();
  if (name.length < 1 || name.length > MEMORY_LIMITS.assigneeMax) {
    fail('assignee.name', `assignee.name must be 1 to ${MEMORY_LIMITS.assigneeMax} characters.`);
  }
  return name;
}

/**
 * Shape checks for an assignee write. `{user_id}` / `{userId}` links a member,
 * `{agent_connection_id}` / `{agentConnectionId}` (or `{agent_id}` locally)
 * links an Agent, text stays free text, null clears.
 */
export function normalizeAssigneeInput(value: MemoryAssigneeInput | unknown): NormalizedAssignee {
  if (value === null) return { kind: 'none' };
  if (typeof value === 'string') {
    const name = value.trim();
    if (name.length === 0) return { kind: 'none' };
    if (name.length > MEMORY_LIMITS.assigneeMax) {
      fail('assignee', `assignee must be 1 to ${MEMORY_LIMITS.assigneeMax} characters.`);
    }
    return { kind: 'text', name };
  }
  if (!isPlainObject(value)) {
    return fail(
      'assignee',
      'assignee must be {user_id}, {agent_connection_id}, text, or null to clear it.',
    );
  }
  const userId = value.userId ?? value.user_id;
  const agentId = value.agentConnectionId ?? value.agent_connection_id ?? value.agent_id;
  const allowed = [
    'userId',
    'user_id',
    'agentConnectionId',
    'agent_connection_id',
    'agent_id',
    'name',
  ];
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      fail(
        `assignee.${key}`,
        `assignee.${key} is not allowed. Use user_id, agent_connection_id or name.`,
      );
    }
  }
  const name = assigneeName(value.name);
  if ((userId === undefined) === (agentId === undefined)) {
    fail('assignee', 'assignee takes exactly one of user_id or agent_connection_id.');
  }
  if (userId !== undefined) {
    return { kind: 'member', id: normalizeMemoryId(userId, 'assignee.user_id'), name };
  }
  if (typeof agentId !== 'string') {
    return fail('assignee.agent_connection_id', 'assignee.agent_connection_id must be text.');
  }
  const id = agentId.trim();
  if (UUID_PATTERN.test(id)) return { kind: 'agent', id: id.toLowerCase(), name };
  if (!AGENT_ID_PATTERN.test(id) || id.length > MEMORY_LIMITS.agentIdMax) {
    fail(
      'assignee.agent_connection_id',
      `assignee.agent_connection_id must be a uuid or an Agent id of letters, digits and . _ : - (at most ${MEMORY_LIMITS.agentIdMax}).`,
    );
  }
  return { kind: 'agent', id, name };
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

/** Comparison form of a title, alias or wikilink: one space between words, any case. */
export function memoryNameKey(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Trimmed, one per name whatever its case. 1 to 120 chars each, at most 10. */
export function normalizeAliases(value: unknown): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    fail('aliases', 'aliases must be a list of text.');
  }
  const out = new Map<string, string>();
  for (const raw of value as unknown[]) {
    const alias = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    if (alias.length < 1 || alias.length > MEMORY_LIMITS.aliasMax) {
      fail('aliases', `each alias must be text of 1 to ${MEMORY_LIMITS.aliasMax} characters.`);
    }
    if (/[[\]|]/.test(alias)) {
      fail('aliases', 'an alias cannot contain [, ] or |, which end a [[wikilink]].');
    }
    const key = memoryNameKey(alias);
    if (!out.has(key)) out.set(key, alias);
  }
  if (out.size > MEMORY_LIMITS.aliasesMax) {
    fail('aliases', `at most ${MEMORY_LIMITS.aliasesMax} aliases.`);
  }
  return [...out.values()];
}

/**
 * Status for a type, defaulting when omitted. `archived` is never set
 * directly: archive and unarchive own it so archived_at and status agree.
 * For a task, `project` is the project it is in; without one the default
 * statuses apply.
 */
export function normalizeStatus(
  type: MemoryRecordType,
  value: unknown,
  project?: MemoryStatusProject,
): string {
  if (value === undefined || value === null) {
    return type === 'task' ? defaultTaskStatusForProject(project) : MEMORY_DEFAULT_STATUS[type];
  }
  const allowed = type === 'task' ? allowedTaskStatuses(project) : MEMORY_STATUSES_BY_TYPE[type];
  if (typeof value !== 'string' || !allowed.includes(value)) {
    const where = type === 'task' && hasCustomStatuses(project) ? ' in this project' : '';
    fail('status', `status for a ${type}${where} must be one of: ${allowed.join(', ')}.`);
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
  if (type === 'project' && key === 'statuses') {
    return normalizeProjectStatuses(value);
  }
  if (key === 'space') {
    if (!(MEMORY_SPACES as readonly unknown[]).includes(value)) {
      fail('fields.space', `fields.space must be one of: ${MEMORY_SPACES.join(', ')}.`);
    }
    return value;
  }
  if (type === 'decision' && key === 'decided_on') {
    if (typeof value !== 'string' || !isValidMemoryDate(value)) {
      fail('fields.decided_on', 'fields.decided_on must be a date in YYYY-MM-DD form.');
    }
    return value;
  }
  if (type === 'person' && (key === 'role' || key === 'org')) {
    return freeText(value, key, MEMORY_LIMITS.fieldTextMax);
  }
  if (type === 'source') {
    if (key === 'author') return freeText(value, key, MEMORY_LIMITS.fieldTextMax);
    if (key === 'url') {
      const url = freeText(value, key, MEMORY_LIMITS.sourceUrlMax);
      if (!/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) {
        fail('fields.url', 'fields.url must be an http(s) address.');
      }
      return url;
    }
    if (key === 'file_id') return normalizeMemoryId(value, 'fields.file_id');
    if (key === 'published_on') {
      if (typeof value !== 'string' || !isValidMemoryDate(value)) {
        fail('fields.published_on', 'fields.published_on must be a date in YYYY-MM-DD form.');
      }
      return value;
    }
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

/** Validated `fields` for a new record. A task without a priority has none. */
export function normalizeFields(type: MemoryRecordType, value: unknown): MemoryFields {
  if (value === undefined || value === null) {
    return {};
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
  return out;
}

/** Merge a fields patch into existing fields. `null` clears a field, priority included. */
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
  return out;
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
  content: Pick<MemoryRecordContent, 'title' | 'body' | 'tags'> &
    Partial<Pick<MemoryRecordContent, 'aliases' | 'type' | 'fields'>>,
): void {
  const parts: Array<[string, string]> = [
    ['title', content.title],
    ['body', content.body],
    ['tags', content.tags.join('\n')],
    ['aliases', content.aliases?.join('\n') ?? ''],
  ];
  if (content.type === 'person' || content.type === 'source') {
    for (const [key, value] of Object.entries(content.fields ?? {})) {
      if (typeof value === 'string') parts.push([`fields.${key}`, value]);
    }
  }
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

/**
 * Full validation of a create change. Returns the stored content. For a task,
 * `project` is the project it is created in, whose statuses apply.
 */
export function validateCreate(
  change: MemoryCreateChange,
  project?: MemoryStatusProject,
): MemoryRecordContent {
  if (!isMemoryRecordType(change.type)) {
    fail('type', `type must be one of: ${MEMORY_RECORD_TYPES.join(', ')}.`);
  }
  const type = change.type;
  const aliases = normalizeAliases(change.aliases);
  const content: MemoryRecordContent = {
    type,
    title: normalizeTitle(change.title),
    body: normalizeBody(change.body),
    tags: normalizeTags(change.tags),
    status: normalizeStatus(type, change.status, project),
    fields: normalizeFields(type, change.fields),
    ...(aliases.length > 0 ? { aliases } : {}),
  };
  assertNoSecrets(content);
  return content;
}

/** Shape checks for an update patch that need no stored record. */
export function assertUpdatePatchShape(patch: unknown): asserts patch is MemoryUpdatePatch {
  if (!isPlainObject(patch)) {
    fail('patch', 'patch must be an object.');
  }
  const allowed = ['title', 'body', 'tags', 'aliases', 'status', 'fields', 'key', 'assignee'];
  for (const key of Object.keys(patch)) {
    if (!allowed.includes(key)) {
      fail(`patch.${key}`, `patch.${key} cannot be changed. Allowed: ${allowed.join(', ')}.`);
    }
  }
  if (Object.values(patch).every((value) => value === undefined)) {
    fail(
      'patch',
      'patch is empty: change at least one of title, body, tags, aliases, status, fields, key or assignee.',
    );
  }
}

/**
 * Apply an update patch to the current content. The type never changes. For a
 * task, `project` is the project it is in, whose statuses apply.
 */
export function applyUpdatePatch(
  current: MemoryRecordContent,
  patch: MemoryUpdatePatch,
  project?: MemoryStatusProject,
): MemoryRecordContent {
  assertUpdatePatchShape(patch);
  const type = current.type;
  const aliases = patch.aliases === undefined ? current.aliases : normalizeAliases(patch.aliases);
  const next: MemoryRecordContent = {
    type,
    title: patch.title === undefined ? current.title : normalizeTitle(patch.title),
    body: patch.body === undefined ? current.body : normalizeBody(patch.body),
    tags: patch.tags === undefined ? current.tags : normalizeTags(patch.tags),
    status:
      patch.status === undefined ? current.status : normalizeStatus(type, patch.status, project),
    fields:
      patch.fields === undefined
        ? current.fields
        : mergeFieldsPatch(type, current.fields, patch.fields),
    ...(aliases && aliases.length > 0 ? { aliases } : {}),
  };
  assertNoSecrets(next);
  return next;
}
