/**
 * A memory store in one SQLite file, through Node's built-in `node:sqlite`
 * (Node 22.16 and newer, no flag; earlier 22.x builds ship SQLite without FTS5).
 * Search uses FTS5 with Porter stemming.
 */
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import {
  compareSprints,
  type LinkQuery,
  type MemoryBackend,
  type RecordQuery,
  type SprintQuery,
} from './backend.js';
import { parseSearchQuery, toFts5Query } from './search-query.js';
import { LocalMemoryStore, type LocalMemoryStoreOptions } from './store.js';
import type {
  MemoryLink,
  MemoryLinkType,
  MemoryRecord,
  MemoryRecordType,
  MemoryRevision,
  MemoryRevisionKind,
  MemorySnapshot,
  MemorySprint,
  MemorySprintCompletionStats,
  MemorySprintStatus,
} from './types.js';

/** The file name inside the Unisoul home folder. */
export const MEMORY_DB_FILE = 'memory.db';

/** Schema version stored in `PRAGMA user_version`. */
export const MEMORY_SQLITE_SCHEMA_VERSION = 1;

/**
 * The default database path: `$UNISOUL_MEMORY_DB`, else `memory.db` inside
 * `$UNISOUL_HOME`, else `~/.unisoul/memory.db`. A leading `~` is expanded.
 */
export function defaultMemoryDbPath(
  env: Record<string, string | undefined> = process.env,
  options: { homedir?: string } = {},
): string {
  const userHome = options.homedir ?? homedir();
  const expand = (value: string) =>
    value === '~'
      ? userHome
      : value.startsWith('~/') || value.startsWith('~\\')
        ? join(userHome, value.slice(2))
        : value;
  const explicit = env.UNISOUL_MEMORY_DB?.trim();
  if (explicit) {
    return resolve(expand(explicit));
  }
  const home = env.UNISOUL_HOME?.trim();
  return resolve(home ? expand(home) : join(userHome, '.unisoul'), MEMORY_DB_FILE);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('project', 'task', 'note', 'decision')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  fields TEXT NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  created_by_agent_connection_id TEXT,
  created_by_name TEXT NOT NULL,
  created_by_user_id TEXT,
  updated_at TEXT NOT NULL,
  updated_by_agent_connection_id TEXT,
  updated_by_name TEXT NOT NULL,
  updated_by_user_id TEXT,
  archived_at TEXT,
  sprint_id TEXT,
  UNIQUE (id, workspace_id)
);
CREATE INDEX IF NOT EXISTS memory_records_list_idx
  ON memory_records (workspace_id, type, archived_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS memory_records_sprint_idx ON memory_records (sprint_id);

CREATE TABLE IF NOT EXISTS memory_record_revisions (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL REFERENCES memory_records (id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('create', 'update', 'archive', 'unarchive')),
  reason TEXT,
  snapshot TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  agent_connection_id TEXT,
  actor_name TEXT NOT NULL,
  actor_user_id TEXT,
  client TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (record_id, revision)
);

CREATE TABLE IF NOT EXISTS memory_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  link_type TEXT NOT NULL CHECK (link_type IN ('contains', 'depends_on', 'related_to')),
  reason TEXT,
  created_at TEXT NOT NULL,
  created_by_agent_connection_id TEXT,
  created_by_name TEXT NOT NULL,
  created_by_user_id TEXT,
  removed_at TEXT,
  removed_by_agent_connection_id TEXT,
  removed_by_name TEXT,
  removed_by_user_id TEXT,
  removed_reason TEXT,
  FOREIGN KEY (from_id, workspace_id) REFERENCES memory_records (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (to_id, workspace_id) REFERENCES memory_records (id, workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS memory_links_active_uniq
  ON memory_links (from_id, to_id, link_type) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS memory_links_single_parent_uniq
  ON memory_links (to_id) WHERE link_type = 'contains' AND removed_at IS NULL;
CREATE INDEX IF NOT EXISTS memory_links_to_idx ON memory_links (workspace_id, to_id);
CREATE INDEX IF NOT EXISTS memory_links_from_idx ON memory_links (workspace_id, from_id);

CREATE TABLE IF NOT EXISTS memory_project_sprints (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  goal TEXT,
  starts_on TEXT,
  ends_on TEXT,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'completed')),
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  started_at TEXT,
  completed_at TEXT,
  completion_stats TEXT,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  created_by_agent_connection_id TEXT,
  created_by_user_id TEXT,
  created_by_name TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by_agent_connection_id TEXT,
  updated_by_user_id TEXT,
  updated_by_name TEXT NOT NULL,
  FOREIGN KEY (project_id, workspace_id) REFERENCES memory_records (id, workspace_id) ON DELETE CASCADE,
  UNIQUE (id, workspace_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS memory_project_sprints_one_active_uniq
  ON memory_project_sprints (project_id) WHERE status = 'active' AND archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS memory_project_sprints_slug_uniq
  ON memory_project_sprints (project_id, slug) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS memory_project_sprints_list_idx
  ON memory_project_sprints (workspace_id, project_id, position);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_records_fts USING fts5 (
  title, body, content = 'memory_records', content_rowid = 'rowid', tokenize = 'porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS memory_records_fts_insert AFTER INSERT ON memory_records BEGIN
  INSERT INTO memory_records_fts (rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS memory_records_fts_delete AFTER DELETE ON memory_records BEGIN
  INSERT INTO memory_records_fts (memory_records_fts, rowid, title, body)
    VALUES ('delete', old.rowid, old.title, old.body);
END;
CREATE TRIGGER IF NOT EXISTS memory_records_fts_update AFTER UPDATE OF title, body ON memory_records BEGIN
  INSERT INTO memory_records_fts (memory_records_fts, rowid, title, body)
    VALUES ('delete', old.rowid, old.title, old.body);
  INSERT INTO memory_records_fts (rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;
`;

type Row = Record<string, SQLInputValue>;

const RECORD_COLUMNS = [
  'id',
  'workspace_id',
  'type',
  'title',
  'body',
  'tags',
  'status',
  'fields',
  'revision',
  'created_at',
  'created_by_agent_connection_id',
  'created_by_name',
  'created_by_user_id',
  'updated_at',
  'updated_by_agent_connection_id',
  'updated_by_name',
  'updated_by_user_id',
  'archived_at',
  'sprint_id',
] as const;

const LINK_COLUMNS = [
  'id',
  'workspace_id',
  'from_id',
  'to_id',
  'link_type',
  'reason',
  'created_at',
  'created_by_agent_connection_id',
  'created_by_name',
  'created_by_user_id',
  'removed_at',
  'removed_by_agent_connection_id',
  'removed_by_name',
  'removed_by_user_id',
  'removed_reason',
] as const;

const SPRINT_COLUMNS = [
  'id',
  'workspace_id',
  'project_id',
  'name',
  'slug',
  'goal',
  'starts_on',
  'ends_on',
  'status',
  'position',
  'revision',
  'started_at',
  'completed_at',
  'completion_stats',
  'archived_at',
  'created_at',
  'created_by_agent_connection_id',
  'created_by_user_id',
  'created_by_name',
  'updated_at',
  'updated_by_agent_connection_id',
  'updated_by_user_id',
  'updated_by_name',
] as const;

const iso = (value: Date | null | undefined): string | null => (value ? value.toISOString() : null);
const date = (value: unknown): Date | null => (typeof value === 'string' ? new Date(value) : null);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function recordRow(record: MemoryRecord): Row {
  return {
    id: record.id,
    workspace_id: record.workspaceId,
    type: record.type,
    title: record.title,
    body: record.body,
    tags: JSON.stringify(record.tags),
    status: record.status,
    fields: JSON.stringify(record.fields),
    revision: record.revision,
    created_at: iso(record.createdAt),
    created_by_agent_connection_id: record.createdByAgentConnectionId,
    created_by_name: record.createdByName,
    created_by_user_id: record.createdByUserId ?? null,
    updated_at: iso(record.updatedAt),
    updated_by_agent_connection_id: record.updatedByAgentConnectionId,
    updated_by_name: record.updatedByName,
    updated_by_user_id: record.updatedByUserId ?? null,
    archived_at: iso(record.archivedAt),
    sprint_id: record.sprintId ?? null,
  };
}

function toRecord(row: Record<string, unknown>): MemoryRecord {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    type: row.type as MemoryRecordType,
    title: row.title as string,
    body: row.body as string,
    tags: JSON.parse(row.tags as string) as string[],
    status: row.status as string,
    fields: JSON.parse(row.fields as string) as Record<string, unknown>,
    revision: Number(row.revision),
    createdAt: date(row.created_at)!,
    createdByAgentConnectionId: text(row.created_by_agent_connection_id),
    createdByName: row.created_by_name as string,
    createdByUserId: text(row.created_by_user_id),
    updatedAt: date(row.updated_at)!,
    updatedByAgentConnectionId: text(row.updated_by_agent_connection_id),
    updatedByName: row.updated_by_name as string,
    updatedByUserId: text(row.updated_by_user_id),
    archivedAt: date(row.archived_at),
    sprintId: text(row.sprint_id),
  };
}

function linkRow(link: MemoryLink): Row {
  return {
    id: link.id,
    workspace_id: link.workspaceId,
    from_id: link.fromId,
    to_id: link.toId,
    link_type: link.linkType,
    reason: link.reason,
    created_at: iso(link.createdAt),
    created_by_agent_connection_id: link.createdByAgentConnectionId,
    created_by_name: link.createdByName,
    created_by_user_id: link.createdByUserId ?? null,
    removed_at: iso(link.removedAt),
    removed_by_agent_connection_id: link.removedByAgentConnectionId,
    removed_by_name: link.removedByName,
    removed_by_user_id: link.removedByUserId ?? null,
    removed_reason: link.removedReason,
  };
}

function toLink(row: Record<string, unknown>): MemoryLink {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    fromId: row.from_id as string,
    toId: row.to_id as string,
    linkType: row.link_type as MemoryLinkType,
    reason: text(row.reason),
    createdAt: date(row.created_at)!,
    createdByAgentConnectionId: text(row.created_by_agent_connection_id),
    createdByName: row.created_by_name as string,
    createdByUserId: text(row.created_by_user_id),
    removedAt: date(row.removed_at),
    removedByAgentConnectionId: text(row.removed_by_agent_connection_id),
    removedByName: text(row.removed_by_name),
    removedByUserId: text(row.removed_by_user_id),
    removedReason: text(row.removed_reason),
  };
}

function sprintRow(sprint: MemorySprint): Row {
  return {
    id: sprint.id,
    workspace_id: sprint.workspaceId,
    project_id: sprint.projectId,
    name: sprint.name,
    slug: sprint.slug,
    goal: sprint.goal,
    starts_on: sprint.startsOn,
    ends_on: sprint.endsOn,
    status: sprint.status,
    position: sprint.position,
    revision: sprint.revision,
    started_at: iso(sprint.startedAt),
    completed_at: iso(sprint.completedAt),
    completion_stats: sprint.completionStats ? JSON.stringify(sprint.completionStats) : null,
    archived_at: iso(sprint.archivedAt),
    created_at: iso(sprint.createdAt),
    created_by_agent_connection_id: sprint.createdByAgentConnectionId,
    created_by_user_id: sprint.createdByUserId,
    created_by_name: sprint.createdByName,
    updated_at: iso(sprint.updatedAt),
    updated_by_agent_connection_id: sprint.updatedByAgentConnectionId,
    updated_by_user_id: sprint.updatedByUserId,
    updated_by_name: sprint.updatedByName,
  };
}

function toSprint(row: Record<string, unknown>): MemorySprint {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    projectId: row.project_id as string,
    name: row.name as string,
    slug: row.slug as string,
    goal: text(row.goal),
    startsOn: text(row.starts_on),
    endsOn: text(row.ends_on),
    status: row.status as MemorySprintStatus,
    position: Number(row.position),
    revision: Number(row.revision),
    startedAt: date(row.started_at),
    completedAt: date(row.completed_at),
    completionStats:
      typeof row.completion_stats === 'string'
        ? (JSON.parse(row.completion_stats) as MemorySprintCompletionStats)
        : null,
    archivedAt: date(row.archived_at),
    createdAt: date(row.created_at)!,
    createdByAgentConnectionId: text(row.created_by_agent_connection_id),
    createdByUserId: text(row.created_by_user_id),
    createdByName: row.created_by_name as string,
    updatedAt: date(row.updated_at)!,
    updatedByAgentConnectionId: text(row.updated_by_agent_connection_id),
    updatedByUserId: text(row.updated_by_user_id),
    updatedByName: row.updated_by_name as string,
  };
}

/** Named parameters with their `:` prefix, which every node:sqlite version accepts. */
function named(row: Row): Row {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [`:${key}`, value]));
}

function insertSql(table: string, columns: readonly string[]): string {
  return `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((c) => `:${c}`).join(', ')})`;
}

function updateSql(table: string, columns: readonly string[]): string {
  const sets = columns
    .filter((column) => column !== 'id')
    .map((column) => `${column} = :${column}`)
    .join(', ');
  return `UPDATE ${table} SET ${sets} WHERE id = :id`;
}

type SqliteModule = typeof NodeSqlite;

function loadSqlite(): SqliteModule {
  // Loaded on first use so importing this package never pulls in node:sqlite.
  const require = createRequire(import.meta.url);
  try {
    return require('node:sqlite') as SqliteModule;
  } catch (error) {
    throw new Error(
      `SqliteMemoryStore needs node:sqlite (Node 22.16 or newer). ${error instanceof Error ? error.message : ''}`.trim(),
      { cause: error },
    );
  }
}

/** Node versions before 22.16 ship a SQLite built without FTS5, which memory search needs. */
export const MEMORY_MIN_NODE_VERSION = '22.16';

function fts5Available(db: DatabaseSync): boolean {
  const rows = db.prepare('PRAGMA compile_options').all() as Record<string, SQLInputValue>[];
  return rows.some((row) => Object.values(row)[0] === 'ENABLE_FTS5');
}

/** True when `path` is the default database, `~/.unisoul/memory.db`. */
export function isDefaultMemoryDbPath(path: string, options: { homedir?: string } = {}): boolean {
  if (path === ':memory:') return false;
  const userHome = options.homedir ?? homedir();
  return resolve(path) === resolve(join(userHome, '.unisoul'), MEMORY_DB_FILE);
}

function restrictToOwner(target: string, mode: number): void {
  try {
    chmodSync(target, mode);
  } catch {
    // Windows and some file systems do not support POSIX modes.
  }
}

/** The SQLite storage primitives. Rules live in the engine. */
export class SqliteBackend implements MemoryBackend {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private depth = 0;
  private closed = false;

  constructor(path: string) {
    const { DatabaseSync } = loadSqlite();
    // Only the default ~/.unisoul/memory.db is made private; a path the user chose is left alone.
    const isPrivate = isDefaultMemoryDbPath(path);
    if (path !== ':memory:') {
      const dir = dirname(path);
      if (isPrivate) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        restrictToOwner(dir, 0o700);
        // Create the file owner-only before SQLite opens it, so it is never briefly readable.
        if (!existsSync(path)) {
          try {
            closeSync(openSync(path, 'a', 0o600));
          } catch {
            // Fall through: SQLite reports the real open error.
          }
        }
        restrictToOwner(path, 0o600);
      } else {
        mkdirSync(dir, { recursive: true });
      }
    }
    this.db = new DatabaseSync(path);
    if (!fts5Available(this.db)) {
      this.db.close();
      throw new Error(
        `SqliteMemoryStore needs SQLite with FTS5, which Node.js ${MEMORY_MIN_NODE_VERSION} and newer include. This is Node.js ${process.version}. Upgrade Node.js to ${MEMORY_MIN_NODE_VERSION} or newer.`,
      );
    }
    this.db.exec('PRAGMA busy_timeout = 5000');
    if (path !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL');
      if (isPrivate) {
        // The WAL and shared-memory files hold the same data as the database.
        for (const suffix of ['', '-wal', '-shm']) {
          if (existsSync(path + suffix)) restrictToOwner(path + suffix, 0o600);
        }
      }
    }
    this.db.exec('PRAGMA foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    const version = Number(
      (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    );
    if (version > MEMORY_SQLITE_SCHEMA_VERSION) {
      throw new Error(
        `This memory database uses schema ${version}, newer than this version of @unisoul-ai/memory understands (${MEMORY_SQLITE_SCHEMA_VERSION}). Upgrade the package.`,
      );
    }
    if (version < MEMORY_SQLITE_SCHEMA_VERSION) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db.exec(SCHEMA);
        this.db.exec(`PRAGMA user_version = ${MEMORY_SQLITE_SCHEMA_VERSION}`);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
    }
  }

  private prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private all(sql: string, ...params: SQLInputValue[]): Record<string, unknown>[] {
    return this.prepare(sql).all(...params) as Record<string, unknown>[];
  }

  transaction<T>(fn: () => T): T {
    if (this.depth > 0) {
      return fn();
    }
    // IMMEDIATE takes the write lock up front, so two processes on one file serialise.
    this.db.exec('BEGIN IMMEDIATE');
    this.depth += 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  getRecord(workspaceId: string, id: string): MemoryRecord | null {
    const row = this.prepare('SELECT * FROM memory_records WHERE id = ? AND workspace_id = ?').get(
      id,
      workspaceId,
    );
    return row ? toRecord(row) : null;
  }

  insertRecord(record: MemoryRecord): void {
    this.prepare(insertSql('memory_records', RECORD_COLUMNS)).run(named(recordRow(record)));
  }

  updateRecord(record: MemoryRecord): void {
    this.prepare(updateSql('memory_records', RECORD_COLUMNS)).run(named(recordRow(record)));
  }

  listRecords(workspaceId: string, query: RecordQuery = {}): MemoryRecord[] {
    const where = ['workspace_id = ?'];
    const params: SQLInputValue[] = [workspaceId];
    if (query.type !== undefined) {
      where.push('type = ?');
      params.push(query.type);
    }
    if (!query.includeArchived) {
      where.push('archived_at IS NULL');
    }
    if (query.sprintId !== undefined) {
      where.push('sprint_id = ?');
      params.push(query.sprintId);
    }
    if (query.ids !== undefined) {
      if (query.ids.length === 0) return [];
      where.push(`id IN (${query.ids.map(() => '?').join(', ')})`);
      params.push(...query.ids);
    }
    return this.all(`SELECT * FROM memory_records WHERE ${where.join(' AND ')}`, ...params).map(
      toRecord,
    );
  }

  textSearch(workspaceId: string, query: string): Map<string, number> {
    const match = toFts5Query(parseSearchQuery(query));
    const out = new Map<string, number>();
    if (!match) {
      return out;
    }
    // bm25 is lower-is-better; negate so higher is more relevant. Title weighs 4x body.
    const rows = this.all(
      `SELECT r.id AS id, -bm25(memory_records_fts, 4.0, 1.0) AS rank
         FROM memory_records_fts
         JOIN memory_records r ON r.rowid = memory_records_fts.rowid
        WHERE memory_records_fts MATCH ? AND r.workspace_id = ?`,
      match,
      workspaceId,
    );
    for (const row of rows) {
      out.set(row.id as string, Number(row.rank));
    }
    return out;
  }

  insertRevision(workspaceId: string, revision: MemoryRevision): void {
    this.prepare(
      `INSERT INTO memory_record_revisions
         (id, record_id, workspace_id, revision, change_kind, reason, snapshot, content_sha256,
          agent_connection_id, actor_name, actor_user_id, client, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      revision.id,
      revision.recordId,
      workspaceId,
      revision.revision,
      revision.changeKind,
      revision.reason,
      JSON.stringify(revision.snapshot),
      revision.contentSha256,
      revision.agentConnectionId,
      revision.actorName,
      revision.actorUserId ?? null,
      revision.client,
      revision.createdAt.toISOString(),
    );
  }

  listRevisions(workspaceId: string, recordId: string): MemoryRevision[] {
    return this.all(
      `SELECT * FROM memory_record_revisions
        WHERE workspace_id = ? AND record_id = ? ORDER BY revision DESC`,
      workspaceId,
      recordId,
    ).map((row) => ({
      id: row.id as string,
      recordId: row.record_id as string,
      revision: Number(row.revision),
      changeKind: row.change_kind as MemoryRevisionKind,
      reason: text(row.reason),
      snapshot: JSON.parse(row.snapshot as string) as MemorySnapshot,
      contentSha256: row.content_sha256 as string,
      agentConnectionId: text(row.agent_connection_id),
      actorName: row.actor_name as string,
      actorUserId: text(row.actor_user_id),
      client: text(row.client),
      createdAt: date(row.created_at)!,
    }));
  }

  insertLink(link: MemoryLink): void {
    this.prepare(insertSql('memory_links', LINK_COLUMNS)).run(named(linkRow(link)));
  }

  updateLink(link: MemoryLink): void {
    this.prepare(updateSql('memory_links', LINK_COLUMNS)).run(named(linkRow(link)));
  }

  listLinks(workspaceId: string, query: LinkQuery = {}): MemoryLink[] {
    const where = ['workspace_id = ?'];
    const params: SQLInputValue[] = [workspaceId];
    if (query.activeOnly !== false) where.push('removed_at IS NULL');
    if (query.fromId !== undefined) {
      where.push('from_id = ?');
      params.push(query.fromId);
    }
    if (query.toId !== undefined) {
      where.push('to_id = ?');
      params.push(query.toId);
    }
    if (query.eitherId !== undefined) {
      where.push('(from_id = ? OR to_id = ?)');
      params.push(query.eitherId, query.eitherId);
    }
    if (query.linkType !== undefined) {
      where.push('link_type = ?');
      params.push(query.linkType);
    }
    return this.all(
      `SELECT * FROM memory_links WHERE ${where.join(' AND ')} ORDER BY created_at ASC, id ASC`,
      ...params,
    ).map(toLink);
  }

  getSprint(workspaceId: string, id: string): MemorySprint | null {
    const row = this.prepare(
      'SELECT * FROM memory_project_sprints WHERE id = ? AND workspace_id = ?',
    ).get(id, workspaceId);
    return row ? toSprint(row) : null;
  }

  insertSprint(sprint: MemorySprint): void {
    this.prepare(insertSql('memory_project_sprints', SPRINT_COLUMNS)).run(named(sprintRow(sprint)));
  }

  updateSprint(sprint: MemorySprint): void {
    this.prepare(updateSql('memory_project_sprints', SPRINT_COLUMNS)).run(named(sprintRow(sprint)));
  }

  listSprints(workspaceId: string, query: SprintQuery = {}): MemorySprint[] {
    const where = ['workspace_id = ?'];
    const params: SQLInputValue[] = [workspaceId];
    if (query.projectId !== undefined) {
      where.push('project_id = ?');
      params.push(query.projectId);
    }
    if (!query.includeArchived) where.push('archived_at IS NULL');
    return this.all(`SELECT * FROM memory_project_sprints WHERE ${where.join(' AND ')}`, ...params)
      .map(toSprint)
      .sort(compareSprints);
  }

  close(): void {
    this.statements.clear();
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

export interface SqliteMemoryStoreOptions extends LocalMemoryStoreOptions {
  /** Database file, or ':memory:'. Defaults to `defaultMemoryDbPath()`. */
  path?: string;
}

/** A MemoryStore in one SQLite file. Safe to open from several processes at once. */
export class SqliteMemoryStore extends LocalMemoryStore {
  readonly path: string;

  constructor(options: SqliteMemoryStoreOptions = {}) {
    const path = options.path ?? defaultMemoryDbPath();
    super(new SqliteBackend(path), options);
    this.path = path;
  }
}
