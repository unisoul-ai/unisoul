/**
 * Workspace Files: raw sources that Knowledge cites. A File is uploaded bytes,
 * or a link to (or the location of) a file hosted elsewhere. Its bytes, hash and
 * details never change once it is added; it can only be archived and unarchived.
 * This module has the types, the pure rules and the tool views. The engine runs
 * the writes, and a BlobStore keeps the bytes.
 */
import { pathToFileURL } from 'node:url';
import { containsSecret } from '@unisoul-ai/knowledge';
import {
  FILE_STORAGE_KINDS,
  detectHostProvider,
  normalizeHostProvider,
  type FileStorageKind,
} from './file-hosting.js';
import { memoryGraphRecordView } from './graph.js';
import {
  MEMORY_LIMITS,
  MemoryError,
  type MemoryGraphRecord,
  type MemoryRecord,
  type MemoryScope,
  type MemoryWriteContext,
} from './types.js';
import { normalizeMemoryId, normalizeTags, normalizeTitle } from './validate.js';

export const WORKSPACE_FILE_LIMITS = {
  /** 25 MiB. */
  bytesMax: 25 * 1024 * 1024,
  /** Bytes of UTF-8, the limit of common file systems. */
  filenameMax: 255,
  mimeTypeMax: 127,
  summaryMax: 2_000,
  sourceUrlMax: MEMORY_LIMITS.sourceUrlMax,
  hostLocationMax: 500,
  externalIdMax: 255,
  listDefault: 25,
  listMax: 100,
  /** Characters of text in one read. */
  textDefault: 20_000,
  textMax: 100_000,
  /** 5 MiB. The largest image `file_content` returns as an image block. */
  inlineImageBytesMax: 5 * 1024 * 1024,
  /** Citations returned for one File. */
  citationsMax: 500,
} as const;

export interface WorkspaceFile {
  readonly id: string;
  readonly workspaceId: string;
  /** `uploaded`, or `external`: only a link or a location, with no bytes here. */
  readonly storageKind: FileStorageKind;
  readonly filename: string;
  /** Lower case, without parameters: `text/markdown`. */
  readonly mimeType: string;
  /** Null for an external File. */
  readonly sizeBytes: number | null;
  /** SHA-256 of the bytes in hex. One File per hash in a workspace. Null for an external File. */
  readonly sha256: string | null;
  /** Where the bytes came from, or where an external File is. */
  readonly sourceUrl: string | null;
  /** Who hosts the original: one of `FILE_HOST_PROVIDERS`, or a custom slug. */
  readonly hostProvider: string | null;
  /** Where it is, in words or as a local path: "Shared Drive / Decks / 2026". */
  readonly hostLocation: string | null;
  /** The host's own id for it, such as a Google Drive file id. */
  readonly externalId: string | null;
  readonly title: string | null;
  readonly summary: string | null;
  readonly tags: readonly string[];
  readonly createdAt: Date;
  readonly createdByAgentConnectionId: string | null;
  readonly createdByName: string;
  readonly createdByUserId?: string | null;
  /** The archive columns are the only ones that ever change. All null when not archived. */
  readonly archivedAt: Date | null;
  readonly archivedByAgentConnectionId: string | null;
  readonly archivedByName: string | null;
  readonly archivedByUserId?: string | null;
  readonly archivedReason: string | null;
}

/** The part of a File that archiving sets and unarchiving clears. */
export type WorkspaceFileArchive = Pick<
  WorkspaceFile,
  | 'archivedAt'
  | 'archivedByAgentConnectionId'
  | 'archivedByName'
  | 'archivedByUserId'
  | 'archivedReason'
>;

/**
 * What made a citation: `cited` by a call, or `source_field` when a source's
 * `fields.file_id` names the File. The engine keeps the second kind in step with
 * the field.
 */
export const FILE_CITATION_ORIGINS = ['cited', 'source_field'] as const;
export type FileCitationOrigin = (typeof FILE_CITATION_ORIGINS)[number];

/** A record cites a File. At most one active citation per record and File. */
export interface FileCitation {
  id: string;
  workspaceId: string;
  recordId: string;
  fileId: string;
  origin: FileCitationOrigin;
  /** Why, or which part: "p. 12, churn table". */
  reason: string | null;
  createdAt: Date;
  createdByAgentConnectionId: string | null;
  createdByName: string;
  createdByUserId?: string | null;
  /** Citations are soft-removed, like links. */
  removedAt: Date | null;
  removedByAgentConnectionId: string | null;
  removedByName: string | null;
  removedByUserId?: string | null;
  removedReason: string | null;
}

/** What `findFiles` returns: Files matching every condition, newest first (time, then id). */
export interface FileFind {
  /** Only these ids. */
  ids?: readonly string[];
  includeArchived?: boolean;
  tag?: string;
  /** An exact type (`text/csv`), or a family (`image/*`). */
  mimeType?: string;
  storageKind?: FileStorageKind;
  /** Exactly this provider, as `normalizeHostProvider` writes it. */
  hostProvider?: string;
  /**
   * Lower-case words. Each must be in the filename, title, summary, source URL,
   * host provider, host location, external id or a tag.
   */
  terms?: readonly string[];
  /** Only Files after this one in the order. */
  after?: { createdAt: Date; id: string };
  limit?: number;
}

export interface FileCitationQuery {
  recordId?: string;
  fileId?: string;
  /** Default true: only citations that were not removed. */
  activeOnly?: boolean;
}

/** What an uploaded and an external File can both say about themselves. */
export interface FileDetailsInput {
  filename: string;
  /** An http(s) address, without a user name or password. */
  sourceUrl?: string | null;
  /** Who hosts the original. Left out, it is worked out from `sourceUrl`. */
  hostProvider?: string | null;
  /** Where the original is, in words or as a local path. */
  hostLocation?: string | null;
  /** The host's own id for it. */
  externalId?: string | null;
  title?: string | null;
  summary?: string | null;
  tags?: string[];
}

export interface FileAddInput extends FileDetailsInput {
  mimeType: string;
  /** Text is stored as UTF-8. */
  content: Uint8Array | string;
}

/** An external File. It needs a `sourceUrl`, a `hostLocation` or both. */
export interface FileLinkInput extends FileDetailsInput {
  /** Default `application/octet-stream`: not known. */
  mimeType?: string | null;
}

export interface FileAddResult {
  file: WorkspaceFile;
  /**
   * False when the workspace already had these exact bytes, or for a link this
   * address: `file` is that File, unchanged.
   */
  created: boolean;
}

export interface FileListOptions {
  /** Words to find in the filename, title, summary, source URL, hosting details and tags. Not the content. */
  query?: string;
  tag?: string;
  /** An exact type (`text/csv`), or a family (`image/*`). */
  mimeType?: string;
  storageKind?: FileStorageKind;
  /** One provider: `google_drive`. */
  hostProvider?: string;
  includeArchived?: boolean;
  limit?: number;
  cursor?: string | null;
}

export interface FileListResult {
  items: WorkspaceFile[];
  nextCursor: string | null;
}

export interface FileContent {
  file: WorkspaceFile;
  bytes: Uint8Array;
}

export interface FileTextOptions {
  /** Characters to skip. Default 0; use the last `nextOffset`. */
  offset?: number;
  /** Default 20,000, at most 100,000. */
  maxChars?: number;
}

export interface FileTextSlice {
  text: string;
  offset: number;
  /** Characters in the whole text. */
  totalChars: number;
  /** Where the next read starts, or null at the end. */
  nextOffset: number | null;
  /** The bytes are not all valid UTF-8: the bad ones read as U+FFFD. */
  lossy: boolean;
}

export interface FileText extends FileTextSlice {
  file: WorkspaceFile;
}

export interface FileCiteInput {
  /** The citing record: a uuid, a ref (DEV-12, #12) or a number. */
  recordId: string;
  fileId: string;
  reason?: string;
}

export interface FileCitationResult {
  citation: FileCitation;
  file: WorkspaceFile;
  record: MemoryRecord;
}

export interface FileCiteResult extends FileCitationResult {
  /** False when the record already cited the File; that citation is returned. */
  created: boolean;
}

/** A File a record cites. */
export interface RecordFile {
  citation: FileCitation;
  file: WorkspaceFile;
}

export interface FileCitationsOptions {
  /** Also list archived records. Default false. */
  includeArchived?: boolean;
}

/** The records that cite one File, oldest citation first. */
export interface FileCitations {
  file: WorkspaceFile;
  total: number;
  citations: Array<{ citation: FileCitation; record: MemoryGraphRecord }>;
  /** There are more than `WORKSPACE_FILE_LIMITS.citationsMax`. */
  truncated: boolean;
}

/** The Files part of a MemoryStore. */
export interface FileStore {
  /** Add a File. Bytes the workspace already has return the File that holds them. */
  addFile(input: FileAddInput, context?: MemoryWriteContext): Promise<FileAddResult>;
  /**
   * Add an external File: a link to, or the location of, a file hosted
   * elsewhere. Nothing is fetched and no bytes are stored. An address the
   * workspace already links to returns that File.
   */
  linkFile(input: FileLinkInput, context?: MemoryWriteContext): Promise<FileAddResult>;
  /** One File's details. Archived Files are returned. */
  getFile(id: string, scope?: MemoryScope): Promise<WorkspaceFile>;
  /** The bytes, checked against the File's hash. An external File fails with `file_external`. */
  getFileContent(id: string, scope?: MemoryScope): Promise<FileContent>;
  /**
   * The path of an uploaded File's bytes on this machine, for a store that keeps
   * them as local files. Null for any other store. The bytes are checked first,
   * as in `getFileContent`. The path is for reading: nothing may write to it.
   */
  getFileLocalPath?(id: string, scope?: MemoryScope): Promise<string | null>;
  /** Part of a text File (`isTextMimeType`) as a string. Refused for other types. */
  getFileText(id: string, options?: FileTextOptions, scope?: MemoryScope): Promise<FileText>;
  /** Files, newest first. */
  listFiles(options?: FileListOptions, scope?: MemoryScope): Promise<FileListResult>;
  /** Hide a File from lists. Its bytes and citations stay. */
  archiveFile(
    input: { fileId: string; reason: string },
    context?: MemoryWriteContext,
  ): Promise<WorkspaceFile>;
  unarchiveFile(input: { fileId: string }, context?: MemoryWriteContext): Promise<WorkspaceFile>;
  /** Cite a File from a record. Changes neither of them. */
  citeFile(input: FileCiteInput, context?: MemoryWriteContext): Promise<FileCiteResult>;
  /** Soft-remove a citation. */
  unciteFile(
    input: { recordId: string; fileId: string; reason: string },
    context?: MemoryWriteContext,
  ): Promise<FileCitationResult>;
  /** Which records cite this File? */
  listFileCitations(
    fileId: string,
    options?: FileCitationsOptions,
    scope?: MemoryScope,
  ): Promise<FileCitations>;
  /** Which Files does this record cite? Oldest citation first, archived Files included. */
  listRecordFiles(recordId: string, scope?: MemoryScope): Promise<RecordFile[]>;
}

function fail(field: string, message: string): never {
  throw new MemoryError('validation_failed', message, { field });
}

export function normalizeFileId(value: unknown, field = 'file_id'): string {
  if (typeof value !== 'string') fail(field, `${field} must be a File id (uuid).`);
  try {
    return normalizeMemoryId(value.trim(), field);
  } catch {
    return fail(field, `${field} must be a File id (uuid).`);
  }
}

/** A plain file name: no folders and no control characters, so an export can use it. */
export function normalizeFilename(value: unknown): string {
  if (typeof value !== 'string') fail('filename', 'filename must be text.');
  const name = value.normalize('NFC').trim();
  if (name.length === 0 || Buffer.byteLength(name, 'utf8') > WORKSPACE_FILE_LIMITS.filenameMax) {
    fail('filename', `filename must be 1 to ${WORKSPACE_FILE_LIMITS.filenameMax} bytes.`);
  }
  if (/[/\\\p{Cc}]/u.test(name) || name === '.' || name === '..') {
    fail('filename', 'filename must be a name, without folders or control characters.');
  }
  return name;
}

const MIME_NAME = '[a-z0-9][a-z0-9!#$&^_.+-]*';
const MIME_TYPE = new RegExp(`^${MIME_NAME}/${MIME_NAME}$`);
const MIME_FILTER = new RegExp(`^${MIME_NAME}/(?:\\*|${MIME_NAME})$`);

/** Lower case, parameters dropped: `Text/Plain; charset=utf-8` is `text/plain`. */
export function normalizeMimeType(value: unknown): string {
  const type = typeof value === 'string' ? value.split(';')[0]!.trim().toLowerCase() : '';
  if (type.length > WORKSPACE_FILE_LIMITS.mimeTypeMax || !MIME_TYPE.test(type)) {
    fail('mime_type', 'mime_type must be a MIME type, for example application/pdf.');
  }
  return type;
}

const TEXT_APPLICATION_TYPES = new Set([
  'application/json',
  'application/jsonl',
  'application/x-ndjson',
  'application/xml',
  'application/yaml',
]);

/** True for types `getFileText` reads: text, Markdown, CSV, HTML, JSON, XML, YAML. */
export function isTextMimeType(mimeType: string): boolean {
  return (
    mimeType.startsWith('text/') ||
    TEXT_APPLICATION_TYPES.has(mimeType) ||
    /^[^/]+\/.+\+(?:json|xml|yaml)$/.test(mimeType)
  );
}

/** One line of optional text; blank is none. */
function optionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(field, `${field} must be text.`);
  const text = value.trim();
  if (text.length > max) fail(field, `${field} must be at most ${max} characters.`);
  return text || null;
}

function normalizeSourceUrl(value: unknown): string | null {
  const url = optionalText(value, 'source_url', WORKSPACE_FILE_LIMITS.sourceUrlMax);
  if (url === null) return null;
  if (!/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) {
    fail('source_url', 'source_url must be an http(s) address.');
  }
  const { username, password } = new URL(url);
  if (username || password) {
    fail('source_url', 'source_url must not contain a user name or password.');
  }
  return url;
}

type FileDetails = Pick<
  WorkspaceFile,
  | 'filename'
  | 'mimeType'
  | 'sourceUrl'
  | 'hostProvider'
  | 'hostLocation'
  | 'externalId'
  | 'title'
  | 'summary'
  | 'tags'
>;

function normalizeFileDetails(input: FileDetailsInput, mimeType: unknown): FileDetails {
  const { hostLocationMax, externalIdMax, summaryMax } = WORKSPACE_FILE_LIMITS;
  const title = optionalText(input.title, 'title', MEMORY_LIMITS.titleMax);
  const sourceUrl = normalizeSourceUrl(input.sourceUrl);
  return {
    filename: normalizeFilename(input.filename),
    mimeType: normalizeMimeType(mimeType),
    sourceUrl,
    hostProvider: normalizeHostProvider(input.hostProvider) ?? detectHostProvider(sourceUrl),
    hostLocation: optionalText(input.hostLocation, 'host_location', hostLocationMax),
    externalId: optionalText(input.externalId, 'external_id', externalIdMax),
    title: title === null ? null : normalizeTitle(title),
    summary: optionalText(input.summary, 'summary', summaryMax),
    tags: normalizeTags(input.tags),
  };
}

function refuseSecrets(details: FileDetails, content: string | null = null): void {
  const checks: Array<[field: string, text: string | null]> = [
    ['filename', details.filename],
    ['source_url', details.sourceUrl],
    ['host_provider', details.hostProvider],
    ['host_location', details.hostLocation],
    ['external_id', details.externalId],
    ['title', details.title],
    ['summary', details.summary],
    ['tags', details.tags.join('\n')],
    ['content', content],
  ];
  for (const [field, text] of checks) {
    if (text && containsSecret(text)) {
      throw new MemoryError(
        'secret_detected',
        `The ${field} looks like it contains a secret or credential. Remove it and try again; Files never store secrets.`,
        { field },
      );
    }
  }
}

/** Validate an external File before it is stored. */
export function normalizeFileLink(input: FileLinkInput): FileDetails {
  if (!input || typeof input !== 'object') fail('filename', 'filename is required.');
  const details = normalizeFileDetails(input, input.mimeType ?? 'application/octet-stream');
  if (details.sourceUrl === null && details.hostLocation === null) {
    fail(
      'source_url',
      'An external File needs source_url (an http(s) address), host_location (a path, or where to find it), or both.',
    );
  }
  refuseSecrets(details);
  return details;
}

/** The text of bytes that are valid UTF-8, or null. */
function strictText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export interface NormalizedFileInput extends FileDetails {
  bytes: Uint8Array;
}

/** Validate a File before it is stored, secrets in its details and its text included. */
export function normalizeFileInput(input: FileAddInput): NormalizedFileInput {
  if (!input || typeof input !== 'object') fail('filename', 'filename is required.');
  const { content } = input;
  if (typeof content !== 'string' && !(content instanceof Uint8Array)) {
    fail('content', 'content must be bytes or text.');
  }
  const { bytesMax } = WORKSPACE_FILE_LIMITS;
  const size = typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.length;
  if (size === 0) fail('content', 'content is empty. A File needs at least one byte.');
  if (size > bytesMax) {
    fail('content', `content is ${size} bytes. A File can be at most ${bytesMax} bytes.`);
  }
  // A copy, so a caller reusing its buffer cannot change bytes that were already hashed.
  const bytes = Uint8Array.from(
    typeof content === 'string' ? Buffer.from(content, 'utf8') : content,
  );
  const details = normalizeFileDetails(input, input.mimeType);
  // By the bytes, not the type: text sent as application/octet-stream is still text.
  refuseSecrets(details, strictText(bytes));
  return { ...details, bytes };
}

function wholeNumber(value: unknown, fallback: number, min: number, field: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    fail(field, `${field} must be a whole number of ${min} or more.`);
  }
  return value;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Part of the bytes as UTF-8 text. Never throws on bad bytes and never cuts a
 * character in half: a slice can be one unit longer than `maxChars` for that.
 */
export function readFileText(bytes: Uint8Array, options: FileTextOptions = {}): FileTextSlice {
  const { textDefault, textMax } = WORKSPACE_FILE_LIMITS;
  const max = Math.min(wholeNumber(options.maxChars, textDefault, 1, 'max_chars'), textMax);
  const asked = wholeNumber(options.offset, 0, 0, 'offset');
  const strict = strictText(bytes);
  const text = strict ?? new TextDecoder('utf-8').decode(bytes);
  const splits = (index: number) =>
    index > 0 &&
    index < text.length &&
    isHighSurrogate(text.charCodeAt(index - 1)) &&
    isLowSurrogate(text.charCodeAt(index));
  let offset = Math.min(asked, text.length);
  if (splits(offset)) offset -= 1;
  let end = Math.min(offset + max, text.length);
  if (splits(end)) end += 1;
  return {
    text: text.slice(offset, end),
    offset,
    totalChars: text.length,
    nextOffset: end < text.length ? end : null,
    lossy: strict === null,
  };
}

// -------------------------------------------------------------------- queries

/** Newest first: creation time, then id. */
export function compareFiles(
  left: Pick<WorkspaceFile, 'createdAt' | 'id'>,
  right: Pick<WorkspaceFile, 'createdAt' | 'id'>,
): number {
  const created = right.createdAt.getTime() - left.createdAt.getTime();
  if (created !== 0) return created;
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

/** The reference for what each `FileFind` condition means. `limit` is not one. */
export function fileMatches(file: WorkspaceFile, find: FileFind): boolean {
  if (!find.includeArchived && file.archivedAt !== null) return false;
  if (find.ids !== undefined && !find.ids.includes(file.id)) return false;
  if (find.tag !== undefined && !file.tags.includes(find.tag)) return false;
  if (find.mimeType !== undefined) {
    const family = find.mimeType.endsWith('/*');
    if (family && !file.mimeType.startsWith(find.mimeType.slice(0, -1))) return false;
    if (!family && file.mimeType !== find.mimeType) return false;
  }
  if (find.storageKind !== undefined && file.storageKind !== find.storageKind) return false;
  if (find.hostProvider !== undefined && file.hostProvider !== find.hostProvider) return false;
  if (find.after !== undefined && compareFiles(file, find.after) <= 0) return false;
  if (find.terms?.length) {
    const texts = [
      file.filename,
      file.title,
      file.summary,
      file.sourceUrl,
      file.hostProvider,
      file.hostLocation,
      file.externalId,
      ...file.tags,
    ].map((text) => text?.toLowerCase() ?? '');
    if (!find.terms.every((term) => texts.some((text) => text.includes(term)))) return false;
  }
  return true;
}

export function fileCitationMatches(citation: FileCitation, query: FileCitationQuery): boolean {
  if (query.activeOnly !== false && citation.removedAt !== null) return false;
  if (query.recordId !== undefined && citation.recordId !== query.recordId) return false;
  return query.fileId === undefined || citation.fileId === query.fileId;
}

function encodeFileCursor(file: WorkspaceFile): string {
  const value = { c: file.createdAt.toISOString(), i: file.id };
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeFileCursor(value: unknown): { createdAt: Date; id: string } {
  try {
    const { c, i } = JSON.parse(Buffer.from(value as string, 'base64url').toString('utf8')) as {
      c: string;
      i: string;
    };
    const createdAt = new Date(c);
    if (typeof c !== 'string' || Number.isNaN(createdAt.getTime())) throw new Error('time');
    return { createdAt, id: normalizeMemoryId(i, 'cursor') };
  } catch {
    return fail('cursor', 'cursor is not valid for this list.');
  }
}

/** List options as a query for one File more than the page, to know if there is a next one. */
export function fileFindFromOptions(options: FileListOptions): {
  find: FileFind;
  page(found: WorkspaceFile[]): FileListResult;
} {
  const { listDefault, listMax } = WORKSPACE_FILE_LIMITS;
  const limit = Math.min(wholeNumber(options.limit, listDefault, 1, 'limit'), listMax);
  const query = optionalText(options.query, 'query', MEMORY_LIMITS.queryMax);
  const tag = optionalText(options.tag, 'tag', MEMORY_LIMITS.tagMax)?.toLowerCase();
  const { includeArchived } = options;
  if (includeArchived != null && typeof includeArchived !== 'boolean') {
    fail('include_archived', 'include_archived must be true or false.');
  }
  const mimeType = optionalText(options.mimeType, 'mime_type', WORKSPACE_FILE_LIMITS.mimeTypeMax);
  if (mimeType && !MIME_FILTER.test(mimeType.toLowerCase())) {
    fail('mime_type', 'mime_type must be a type like text/csv, or a family like image/*.');
  }
  const { storageKind } = options;
  if (storageKind != null && !FILE_STORAGE_KINDS.includes(storageKind)) {
    fail('storage_kind', `storage_kind must be one of: ${FILE_STORAGE_KINDS.join(', ')}.`);
  }
  const hostProvider = normalizeHostProvider(options.hostProvider);
  return {
    find: {
      includeArchived: includeArchived === true,
      ...(storageKind ? { storageKind } : {}),
      ...(hostProvider ? { hostProvider } : {}),
      ...(query ? { terms: query.toLowerCase().split(/\s+/) } : {}),
      ...(tag ? { tag } : {}),
      ...(mimeType ? { mimeType: mimeType.toLowerCase() } : {}),
      ...(options.cursor != null ? { after: decodeFileCursor(options.cursor) } : {}),
      limit: limit + 1,
    },
    page(found) {
      const items = found.slice(0, limit);
      return {
        items,
        nextCursor: found.length > limit ? encodeFileCursor(items.at(-1)!) : null,
      };
    },
  };
}

/** The File a source's `fields.file_id` names, or null. */
export function sourceFileId(record: Pick<MemoryRecord, 'type' | 'fields'>): string | null {
  const id = record.type === 'source' ? record.fields.file_id : undefined;
  return typeof id === 'string' ? id : null;
}

// ---------------------------------------------------------------------- views

/** Where an external File is, for an Agent that asked for its content. */
export function externalFileView(file: WorkspaceFile): Record<string, unknown> {
  const where = [
    ...(file.sourceUrl ? ['open source_url'] : []),
    ...(file.hostLocation ? ['look in host_location'] : []),
  ].join(' or ');
  return {
    content_available: false,
    storage_kind: file.storageKind,
    source_url: file.sourceUrl,
    host_provider: file.hostProvider,
    host_location: file.hostLocation,
    external_id: file.externalId,
    message: `This File is hosted elsewhere and its content is not stored here. To read it, ${where}, with a tool that can reach ${file.hostProvider ? 'its host_provider' : 'it'}.`,
  };
}

/**
 * How to open one File outside a tool result: a link that expires and reads only
 * that File, or the path of its bytes on this machine.
 */
export type FileAccessLink =
  { kind: 'url'; downloadUrl: string; expiresAt: Date } | { kind: 'local'; path: string };

/** An uploaded File that is not text, for an Agent that asked for its content. */
export function binaryFileView(
  file: WorkspaceFile,
  access: FileAccessLink | null,
): Record<string, unknown> {
  const what = `This File is ${file.mimeType}, which cannot be returned inline.`;
  const view = { content_available: false, storage_kind: file.storageKind };
  if (file.archivedAt !== null) {
    return {
      ...view,
      message: 'This File is archived, so its content is not offered. Unarchive it to read it.',
    };
  }
  if (!access) {
    return { ...view, message: `${what} This server has no link to offer for it.` };
  }
  if (access.kind === 'local') {
    return {
      ...view,
      local_path: access.path,
      file_uri: pathToFileURL(access.path).href,
      single_file: true,
      message: `${what} Its bytes are on this machine at local_path, without a file extension. Read them there and never change them; copy the file to work on it.`,
    };
  }
  return {
    ...view,
    download_url: access.downloadUrl,
    expires_at: access.expiresAt.toISOString(),
    single_file: true,
    message: `${what} Fetch it from download_url before expires_at. Anyone with the link can read this one File until then, so do not share or store it; call file_content again for a new one.`,
  };
}

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

/** A File as tools return it (snake_case). */
export function workspaceFileView(file: WorkspaceFile): Record<string, unknown> {
  return {
    id: file.id,
    storage_kind: file.storageKind,
    filename: file.filename,
    title: file.title,
    summary: file.summary,
    mime_type: file.mimeType,
    size_bytes: file.sizeBytes,
    sha256: file.sha256,
    source_url: file.sourceUrl,
    host_provider: file.hostProvider,
    host_location: file.hostLocation,
    external_id: file.externalId,
    tags: file.tags,
    // Whether `file_content` returns it as text, so never for an external File.
    is_text: file.storageKind === 'uploaded' && isTextMimeType(file.mimeType),
    created_at: iso(file.createdAt),
    created_by_name: file.createdByName,
    created_by_agent_connection_id: file.createdByAgentConnectionId,
    created_by_user_id: file.createdByUserId ?? null,
    archived: file.archivedAt !== null,
    ...(file.archivedAt
      ? {
          archived_at: iso(file.archivedAt),
          archived_by_name: file.archivedByName,
          archived_reason: file.archivedReason,
        }
      : {}),
  };
}

export function fileCitationView(citation: FileCitation): Record<string, unknown> {
  return {
    id: citation.id,
    record_id: citation.recordId,
    file_id: citation.fileId,
    origin: citation.origin,
    reason: citation.reason,
    created_at: iso(citation.createdAt),
    created_by_name: citation.createdByName,
    ...(citation.removedAt
      ? {
          removed_at: iso(citation.removedAt),
          removed_by_name: citation.removedByName,
          removed_reason: citation.removedReason,
        }
      : {}),
  };
}

export function recordFileView({ citation, file }: RecordFile): Record<string, unknown> {
  return { citation: fileCitationView(citation), file: workspaceFileView(file) };
}

export function fileCitationsView(result: FileCitations): Record<string, unknown> {
  return {
    file: workspaceFileView(result.file),
    total: result.total,
    citations: result.citations.map(({ citation, record }) => ({
      ...fileCitationView(citation),
      record: memoryGraphRecordView(record),
    })),
    truncated: result.truncated,
  };
}
