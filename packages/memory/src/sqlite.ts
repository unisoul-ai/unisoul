/**
 * A memory store in one SQLite file, through Node's built-in `node:sqlite`
 * (Node 22.16 and newer, no flag; earlier 22.x builds ship SQLite without FTS5).
 * Search uses FTS5 with Porter stemming.
 */
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type * as NodeSqlite from 'node:sqlite';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import {
  compareHubs,
  compareSprints,
  type LinkQuery,
  type MemoryBackend,
  type RecordQuery,
  type SprintQuery,
} from './backend.js';
import { LocalBlobStore, MemoryBlobStore, type BlobStore } from './blob-store.js';
import {
  fileMatches,
  type FileCitation,
  type FileCitationOrigin,
  type FileCitationQuery,
  type FileFind,
  type WorkspaceFile,
  type WorkspaceFileArchive,
} from './files.js';
import { externalFileUrlKey, type FileStorageKind } from './file-hosting.js';
import { parseSearchQuery, toFts5Query } from './search-query.js';
import { LocalMemoryStore, type LocalMemoryStoreOptions } from './store.js';
import { dedupeProjectKey, deriveProjectKey } from './validate.js';
import type {
  MemoryHub,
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

/**
 * Schema version stored in `PRAGMA user_version`.
 * 1: records, revisions, links, project sprints, FTS.
 * 2: record numbers and project keys, linked assignees, workspace sprints, sprint merge.
 * 3: Knowledge Hubs.
 * 4: aliases, knowledge types (person, concept, source) and graph link types.
 * 5: Files and file citations.
 * 6: external Files, and where a File is hosted.
 */
export const MEMORY_SQLITE_SCHEMA_VERSION = 6;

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

const SCHEMA_V1 = `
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

/**
 * Version 2, additive. Columns and tables are added, the sprint table is rebuilt
 * so project_id can be NULL (a workspace sprint), and the backfills run in
 * memoryV2Backfill inside the same transaction.
 */
const SCHEMA_V2_COLUMNS = `
ALTER TABLE memory_records ADD COLUMN number INTEGER;
ALTER TABLE memory_records ADD COLUMN key TEXT
  CHECK (key IS NULL OR (length(key) BETWEEN 2 AND 6 AND key GLOB '[A-Z]*' AND key NOT GLOB '*[^A-Z0-9]*'));
ALTER TABLE memory_records ADD COLUMN assignee_user_id TEXT;
ALTER TABLE memory_records ADD COLUMN assignee_agent_connection_id TEXT
  CHECK (assignee_user_id IS NULL OR assignee_agent_connection_id IS NULL);

CREATE TABLE IF NOT EXISTS memory_workspace_counters (
  workspace_id TEXT PRIMARY KEY,
  next_number INTEGER NOT NULL CHECK (next_number >= 1)
);

CREATE TABLE memory_project_sprints_v2 (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id TEXT,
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
  merged_into_sprint_id TEXT,
  FOREIGN KEY (project_id, workspace_id) REFERENCES memory_records (id, workspace_id) ON DELETE CASCADE,
  UNIQUE (id, workspace_id)
);
INSERT INTO memory_project_sprints_v2 (
  id, workspace_id, project_id, name, slug, goal, starts_on, ends_on, status, position, revision,
  started_at, completed_at, completion_stats, archived_at, created_at,
  created_by_agent_connection_id, created_by_user_id, created_by_name, updated_at,
  updated_by_agent_connection_id, updated_by_user_id, updated_by_name
)
SELECT
  id, workspace_id, project_id, name, slug, goal, starts_on, ends_on, status, position, revision,
  started_at, completed_at, completion_stats, archived_at, created_at,
  created_by_agent_connection_id, created_by_user_id, created_by_name, updated_at,
  updated_by_agent_connection_id, updated_by_user_id, updated_by_name
FROM memory_project_sprints;
DROP TABLE memory_project_sprints;
ALTER TABLE memory_project_sprints_v2 RENAME TO memory_project_sprints;
CREATE UNIQUE INDEX memory_project_sprints_one_active_uniq
  ON memory_project_sprints (project_id) WHERE status = 'active' AND archived_at IS NULL;
CREATE UNIQUE INDEX memory_project_sprints_slug_uniq
  ON memory_project_sprints (project_id, slug) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX memory_workspace_sprints_one_active_uniq
  ON memory_project_sprints (workspace_id)
  WHERE project_id IS NULL AND status = 'active' AND archived_at IS NULL;
CREATE UNIQUE INDEX memory_workspace_sprints_slug_uniq
  ON memory_project_sprints (workspace_id, slug) WHERE project_id IS NULL AND archived_at IS NULL;
CREATE INDEX memory_project_sprints_list_idx
  ON memory_project_sprints (workspace_id, project_id, position);
`;

/** Indexes that need the version 2 backfill first. */
const SCHEMA_V2_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS memory_records_number_uniq
  ON memory_records (workspace_id, number);
CREATE UNIQUE INDEX IF NOT EXISTS memory_records_project_key_uniq
  ON memory_records (workspace_id, key) WHERE type = 'project' AND key IS NOT NULL;
`;

/**
 * Version 2 backfill, inside the migration transaction:
 * - numbers every record per workspace by created_at, then id, and sets the counter;
 * - gives projects keys from their title initials (deduped with a numeric suffix);
 * - links a task's free-text assignee to an Agent when exactly one Agent that
 *   wrote to the workspace has that name (case-insensitive). The text stays.
 */
function memoryV2Backfill(db: DatabaseSync): void {
  const workspaces = db
    .prepare('SELECT DISTINCT workspace_id AS ws FROM memory_records')
    .all() as Array<{ ws: string }>;
  const setNumber = db.prepare('UPDATE memory_records SET number = ? WHERE id = ?');
  const setKey = db.prepare('UPDATE memory_records SET key = ? WHERE id = ?');
  const setAgent = db.prepare(
    'UPDATE memory_records SET assignee_agent_connection_id = ? WHERE id = ?',
  );
  const setCounter = db.prepare(
    `INSERT INTO memory_workspace_counters (workspace_id, next_number) VALUES (?, ?)
       ON CONFLICT (workspace_id) DO UPDATE SET next_number = excluded.next_number`,
  );
  for (const { ws } of workspaces) {
    const rows = db
      .prepare(
        `SELECT id, type, title, fields, number FROM memory_records
          WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(ws) as Array<{ id: string; type: string; title: string; fields: string }>;
    let next = 1;
    const taken = new Set<string>();
    for (const row of rows) {
      setNumber.run(next, row.id);
      next += 1;
      if (row.type === 'project') {
        const key = dedupeProjectKey(deriveProjectKey(row.title), (k) => taken.has(k));
        taken.add(key);
        setKey.run(key, row.id);
      }
    }
    setCounter.run(ws, next);

    const agents = new Map<string, Set<string>>();
    for (const agent of db
      .prepare(
        `SELECT agent_connection_id AS id, actor_name AS name FROM memory_record_revisions
          WHERE workspace_id = ? AND agent_connection_id IS NOT NULL`,
      )
      .all(ws) as Array<{ id: string; name: string }>) {
      const key = agent.name.trim().toLowerCase();
      const ids = agents.get(key) ?? new Set<string>();
      ids.add(agent.id);
      agents.set(key, ids);
    }
    for (const row of rows) {
      if (row.type !== 'task') continue;
      const assignee = (JSON.parse(row.fields) as Record<string, unknown>).assignee;
      if (typeof assignee !== 'string') continue;
      const ids = agents.get(assignee.trim().toLowerCase());
      if (ids && ids.size === 1) setAgent.run([...ids][0]!, row.id);
    }
  }
}

/**
 * Version 3, additive: Knowledge Hubs. One row per (workspace, record); a
 * workspace can have several. Safe to run again.
 */
const SCHEMA_V3 = `
CREATE TABLE IF NOT EXISTS memory_hubs (
  workspace_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  slug TEXT,
  display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  added_at TEXT NOT NULL,
  added_by_agent_connection_id TEXT,
  added_by_user_id TEXT,
  added_by_name TEXT NOT NULL,
  PRIMARY KEY (workspace_id, record_id),
  FOREIGN KEY (record_id, workspace_id) REFERENCES memory_records (id, workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS memory_hubs_slug_uniq
  ON memory_hubs (workspace_id, slug) WHERE slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS memory_hubs_list_idx
  ON memory_hubs (workspace_id, display_order, added_at);
`;

/**
 * Version 4: aliases, the person, concept and source types, and the references,
 * supersedes and mentions link types. SQLite cannot change a CHECK, so both
 * tables are rebuilt with every row (and rowid, which the search index points
 * at) unchanged. Foreign keys must be off while it runs: dropping the old
 * records table would otherwise cascade to revisions, links and hubs.
 */
const SCHEMA_V4 = `
CREATE TABLE memory_records_v4 (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  type TEXT NOT NULL
    CHECK (type IN ('project', 'task', 'note', 'decision', 'person', 'concept', 'source')),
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
  number INTEGER,
  key TEXT
    CHECK (key IS NULL OR (length(key) BETWEEN 2 AND 6 AND key GLOB '[A-Z]*' AND key NOT GLOB '*[^A-Z0-9]*')),
  assignee_user_id TEXT,
  assignee_agent_connection_id TEXT
    CHECK (assignee_user_id IS NULL OR assignee_agent_connection_id IS NULL),
  aliases TEXT NOT NULL DEFAULT '[]',
  UNIQUE (id, workspace_id)
);
INSERT INTO memory_records_v4 (
  rowid,
  id, workspace_id, type, title, body, tags, status, fields, revision, created_at,
  created_by_agent_connection_id, created_by_name, created_by_user_id, updated_at,
  updated_by_agent_connection_id, updated_by_name, updated_by_user_id, archived_at, sprint_id,
  number, key, assignee_user_id, assignee_agent_connection_id
)
SELECT
  rowid,
  id, workspace_id, type, title, body, tags, status, fields, revision, created_at,
  created_by_agent_connection_id, created_by_name, created_by_user_id, updated_at,
  updated_by_agent_connection_id, updated_by_name, updated_by_user_id, archived_at, sprint_id,
  number, key, assignee_user_id, assignee_agent_connection_id
FROM memory_records;
DROP TABLE memory_records;
ALTER TABLE memory_records_v4 RENAME TO memory_records;
CREATE INDEX memory_records_list_idx
  ON memory_records (workspace_id, type, archived_at, updated_at DESC);
CREATE INDEX memory_records_sprint_idx ON memory_records (sprint_id);
CREATE UNIQUE INDEX memory_records_number_uniq ON memory_records (workspace_id, number);
CREATE UNIQUE INDEX memory_records_project_key_uniq
  ON memory_records (workspace_id, key) WHERE type = 'project' AND key IS NOT NULL;
CREATE TRIGGER memory_records_fts_insert AFTER INSERT ON memory_records BEGIN
  INSERT INTO memory_records_fts (rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;
CREATE TRIGGER memory_records_fts_delete AFTER DELETE ON memory_records BEGIN
  INSERT INTO memory_records_fts (memory_records_fts, rowid, title, body)
    VALUES ('delete', old.rowid, old.title, old.body);
END;
CREATE TRIGGER memory_records_fts_update AFTER UPDATE OF title, body ON memory_records BEGIN
  INSERT INTO memory_records_fts (memory_records_fts, rowid, title, body)
    VALUES ('delete', old.rowid, old.title, old.body);
  INSERT INTO memory_records_fts (rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;

CREATE TABLE memory_links_v4 (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  link_type TEXT NOT NULL CHECK (
    link_type IN ('contains', 'depends_on', 'related_to', 'references', 'supersedes', 'mentions')
  ),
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
INSERT INTO memory_links_v4 (
  id, workspace_id, from_id, to_id, link_type, reason, created_at,
  created_by_agent_connection_id, created_by_name, created_by_user_id, removed_at,
  removed_by_agent_connection_id, removed_by_name, removed_by_user_id, removed_reason
)
SELECT
  id, workspace_id, from_id, to_id, link_type, reason, created_at,
  created_by_agent_connection_id, created_by_name, created_by_user_id, removed_at,
  removed_by_agent_connection_id, removed_by_name, removed_by_user_id, removed_reason
FROM memory_links;
DROP TABLE memory_links;
ALTER TABLE memory_links_v4 RENAME TO memory_links;
CREATE UNIQUE INDEX memory_links_active_uniq
  ON memory_links (from_id, to_id, link_type) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX memory_links_single_parent_uniq
  ON memory_links (to_id) WHERE link_type = 'contains' AND removed_at IS NULL;
CREATE INDEX memory_links_to_idx ON memory_links (workspace_id, to_id);
CREATE INDEX memory_links_from_idx ON memory_links (workspace_id, from_id);
`;

/**
 * Version 5, additive: Files (metadata; the bytes are in a blob store) and the
 * citations from records to them. The trigger keeps every column but the
 * archive ones as first written, whatever code runs the update. Safe to run again.
 */
const SCHEMA_V5 = `
CREATE TABLE IF NOT EXISTS workspace_files (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  source_url TEXT,
  title TEXT,
  summary TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  created_by_agent_connection_id TEXT,
  created_by_name TEXT NOT NULL,
  created_by_user_id TEXT,
  archived_at TEXT,
  archived_by_agent_connection_id TEXT,
  archived_by_name TEXT,
  archived_by_user_id TEXT,
  archived_reason TEXT,
  UNIQUE (id, workspace_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_files_sha256_uniq ON workspace_files (workspace_id, sha256);
CREATE INDEX IF NOT EXISTS workspace_files_list_idx ON workspace_files (workspace_id, created_at DESC, id DESC);
CREATE TRIGGER IF NOT EXISTS workspace_files_immutable
BEFORE UPDATE OF id, workspace_id, filename, mime_type, size_bytes, sha256, source_url, title,
  summary, tags, created_at, created_by_agent_connection_id, created_by_name, created_by_user_id
ON workspace_files BEGIN
  SELECT RAISE(ABORT, 'Files are immutable');
END;

CREATE TABLE IF NOT EXISTS workspace_file_citations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('cited', 'source_field')),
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
  FOREIGN KEY (record_id, workspace_id) REFERENCES memory_records (id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (file_id, workspace_id) REFERENCES workspace_files (id, workspace_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS workspace_file_citations_active_uniq
  ON workspace_file_citations (record_id, file_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS workspace_file_citations_record_idx
  ON workspace_file_citations (workspace_id, record_id);
CREATE INDEX IF NOT EXISTS workspace_file_citations_file_idx ON workspace_file_citations (workspace_id, file_id);
`;

/**
 * Version 6: external Files, which have no bytes, and where any File is hosted.
 * SQLite cannot drop a NOT NULL, so the table is rebuilt; every existing row is
 * an uploaded File and is otherwise unchanged. Foreign keys must be off while it
 * runs, because citations point at the table. The index and trigger names are
 * free again once the old table is dropped.
 */
const SCHEMA_V6 = `
CREATE TABLE workspace_files_v6 (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  storage_kind TEXT NOT NULL DEFAULT 'uploaded' CHECK (storage_kind IN ('uploaded', 'external')),
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER CHECK (size_bytes > 0),
  sha256 TEXT CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  source_url TEXT,
  normalized_source_url TEXT,
  host_provider TEXT,
  host_location TEXT,
  external_id TEXT,
  title TEXT,
  summary TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  created_by_agent_connection_id TEXT,
  created_by_name TEXT NOT NULL,
  created_by_user_id TEXT,
  archived_at TEXT,
  archived_by_agent_connection_id TEXT,
  archived_by_name TEXT,
  archived_by_user_id TEXT,
  archived_reason TEXT,
  UNIQUE (id, workspace_id),
  CHECK (
    (storage_kind = 'uploaded' AND sha256 IS NOT NULL AND size_bytes IS NOT NULL
      AND normalized_source_url IS NULL)
    OR (storage_kind = 'external' AND sha256 IS NULL AND size_bytes IS NULL
      AND (source_url IS NOT NULL OR host_location IS NOT NULL)
      AND (source_url IS NULL) = (normalized_source_url IS NULL))
  )
);
INSERT INTO workspace_files_v6 (
  rowid,
  id, workspace_id, filename, mime_type, size_bytes, sha256, source_url, title, summary, tags,
  created_at, created_by_agent_connection_id, created_by_name, created_by_user_id, archived_at,
  archived_by_agent_connection_id, archived_by_name, archived_by_user_id, archived_reason
)
SELECT
  rowid,
  id, workspace_id, filename, mime_type, size_bytes, sha256, source_url, title, summary, tags,
  created_at, created_by_agent_connection_id, created_by_name, created_by_user_id, archived_at,
  archived_by_agent_connection_id, archived_by_name, archived_by_user_id, archived_reason
FROM workspace_files;
DROP TABLE workspace_files;
ALTER TABLE workspace_files_v6 RENAME TO workspace_files;
CREATE UNIQUE INDEX workspace_files_sha256_uniq
  ON workspace_files (workspace_id, sha256) WHERE sha256 IS NOT NULL;
CREATE UNIQUE INDEX workspace_files_external_url_uniq
  ON workspace_files (workspace_id, normalized_source_url)
  WHERE storage_kind = 'external' AND normalized_source_url IS NOT NULL;
CREATE INDEX workspace_files_list_idx ON workspace_files (workspace_id, created_at DESC, id DESC);
CREATE TRIGGER workspace_files_immutable
BEFORE UPDATE OF id, workspace_id, storage_kind, filename, mime_type, size_bytes, sha256,
  source_url, normalized_source_url, host_provider, host_location, external_id, title, summary,
  tags, created_at, created_by_agent_connection_id, created_by_name, created_by_user_id
ON workspace_files BEGIN
  SELECT RAISE(ABORT, 'Files are immutable');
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
  'number',
  'key',
  'assignee_user_id',
  'assignee_agent_connection_id',
  'aliases',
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
  'merged_into_sprint_id',
] as const;

const FILE_COLUMNS = [
  'id',
  'workspace_id',
  'storage_kind',
  'filename',
  'mime_type',
  'size_bytes',
  'sha256',
  'source_url',
  'normalized_source_url',
  'host_provider',
  'host_location',
  'external_id',
  'title',
  'summary',
  'tags',
  'created_at',
  'created_by_agent_connection_id',
  'created_by_name',
  'created_by_user_id',
  'archived_at',
  'archived_by_agent_connection_id',
  'archived_by_name',
  'archived_by_user_id',
  'archived_reason',
] as const;

const FILE_CITATION_COLUMNS = [
  'id',
  'workspace_id',
  'record_id',
  'file_id',
  'origin',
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
    number: record.number ?? null,
    key: record.key ?? null,
    assignee_user_id: record.assigneeUserId ?? null,
    assignee_agent_connection_id: record.assigneeAgentConnectionId ?? null,
    aliases: JSON.stringify(record.aliases ?? []),
  };
}

function toRecord(row: Record<string, unknown>): MemoryRecord {
  const aliases = JSON.parse(row.aliases as string) as string[];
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
    number: row.number === null || row.number === undefined ? null : Number(row.number),
    key: text(row.key),
    assigneeUserId: text(row.assignee_user_id),
    assigneeAgentConnectionId: text(row.assignee_agent_connection_id),
    ...(aliases.length > 0 ? { aliases } : {}),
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
    merged_into_sprint_id: sprint.mergedIntoSprintId ?? null,
  };
}

function toSprint(row: Record<string, unknown>): MemorySprint {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    projectId: text(row.project_id),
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
    mergedIntoSprintId: text(row.merged_into_sprint_id),
  };
}

function toHub(row: Record<string, unknown>): MemoryHub {
  return {
    workspaceId: row.workspace_id as string,
    recordId: row.record_id as string,
    slug: text(row.slug),
    displayOrder: Number(row.display_order),
    addedAt: date(row.added_at)!,
    addedByAgentConnectionId: text(row.added_by_agent_connection_id),
    addedByUserId: text(row.added_by_user_id),
    addedByName: row.added_by_name as string,
  };
}

function fileRow(file: WorkspaceFile): Row {
  return {
    id: file.id,
    workspace_id: file.workspaceId,
    storage_kind: file.storageKind,
    filename: file.filename,
    mime_type: file.mimeType,
    size_bytes: file.sizeBytes,
    sha256: file.sha256,
    source_url: file.sourceUrl,
    normalized_source_url: externalFileUrlKey(file),
    host_provider: file.hostProvider,
    host_location: file.hostLocation,
    external_id: file.externalId,
    title: file.title,
    summary: file.summary,
    tags: JSON.stringify(file.tags),
    created_at: iso(file.createdAt),
    created_by_agent_connection_id: file.createdByAgentConnectionId,
    created_by_name: file.createdByName,
    created_by_user_id: file.createdByUserId ?? null,
    archived_at: iso(file.archivedAt),
    archived_by_agent_connection_id: file.archivedByAgentConnectionId,
    archived_by_name: file.archivedByName,
    archived_by_user_id: file.archivedByUserId ?? null,
    archived_reason: file.archivedReason,
  };
}

function toFile(row: Record<string, unknown>): WorkspaceFile {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    storageKind: row.storage_kind as FileStorageKind,
    filename: row.filename as string,
    mimeType: row.mime_type as string,
    sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
    sha256: text(row.sha256),
    sourceUrl: text(row.source_url),
    hostProvider: text(row.host_provider),
    hostLocation: text(row.host_location),
    externalId: text(row.external_id),
    title: text(row.title),
    summary: text(row.summary),
    tags: JSON.parse(row.tags as string) as string[],
    createdAt: date(row.created_at)!,
    createdByAgentConnectionId: text(row.created_by_agent_connection_id),
    createdByName: row.created_by_name as string,
    createdByUserId: text(row.created_by_user_id),
    archivedAt: date(row.archived_at),
    archivedByAgentConnectionId: text(row.archived_by_agent_connection_id),
    archivedByName: text(row.archived_by_name),
    archivedByUserId: text(row.archived_by_user_id),
    archivedReason: text(row.archived_reason),
  };
}

function fileCitationRow(citation: FileCitation): Row {
  return {
    id: citation.id,
    workspace_id: citation.workspaceId,
    record_id: citation.recordId,
    file_id: citation.fileId,
    origin: citation.origin,
    reason: citation.reason,
    created_at: iso(citation.createdAt),
    created_by_agent_connection_id: citation.createdByAgentConnectionId,
    created_by_name: citation.createdByName,
    created_by_user_id: citation.createdByUserId ?? null,
    removed_at: iso(citation.removedAt),
    removed_by_agent_connection_id: citation.removedByAgentConnectionId,
    removed_by_name: citation.removedByName,
    removed_by_user_id: citation.removedByUserId ?? null,
    removed_reason: citation.removedReason,
  };
}

function toFileCitation(row: Record<string, unknown>): FileCitation {
  return {
    id: row.id as string,
    workspaceId: row.workspace_id as string,
    recordId: row.record_id as string,
    fileId: row.file_id as string,
    origin: row.origin as FileCitationOrigin,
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

/**
 * True when `path` is inside the Unisoul home folder: `$UNISOUL_HOME`, else
 * `~/.unisoul`. A leading `~` is expanded. Files there are made owner-only.
 * The same rule as `isUnderUnisoulHome` in `@unisoul-ai/handoff`.
 */
export function isUnderUnisoulHome(
  path: string,
  env: Record<string, string | undefined> = process.env,
  options: { homedir?: string } = {},
): boolean {
  if (path === ':memory:') return false;
  const userHome = options.homedir ?? homedir();
  const raw = env.UNISOUL_HOME?.trim();
  const expanded =
    raw === '~'
      ? userHome
      : raw && (raw.startsWith('~/') || raw.startsWith('~\\'))
        ? join(userHome, raw.slice(2))
        : raw;
  const home = resolve(expanded || join(userHome, '.unisoul'));
  const rel = relative(home, resolve(path));
  // `..name` is a file inside the home; only `..` itself or `../...` is outside.
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Whether the database, and the Files next to it, are made owner-only. */
function isPrivatePath(path: string, privateFiles: boolean | undefined): boolean {
  return (
    path !== ':memory:' &&
    (privateFiles ?? (isDefaultMemoryDbPath(path) || isUnderUnisoulHome(path)))
  );
}

function restrictToOwner(target: string, mode: number): void {
  try {
    chmodSync(target, mode);
  } catch {
    // Windows and some file systems do not support POSIX modes.
  }
}

/** A read-only SQLite connection could not initialize. */
export class ReadOnlyMemoryOpenError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'ReadOnlyMemoryOpenError';
  }
}

/** The SQLite storage primitives. Rules live in the engine. */
export class SqliteBackend implements MemoryBackend {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private depth = 0;
  private closed = false;

  constructor(path: string, options: { privateFiles?: boolean; readOnly?: boolean } = {}) {
    const { DatabaseSync } = loadSqlite();
    // Files inside the Unisoul home ($UNISOUL_HOME or ~/.unisoul) are owner-only;
    // a path the user chose elsewhere is left alone unless privateFiles says otherwise.
    const isPrivate = isPrivatePath(path, options.privateFiles);
    if (!options.readOnly && path !== ':memory:') {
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
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(path, { readOnly: options.readOnly });
      this.db = db;
      if (!fts5Available(this.db)) {
        throw new Error(
          `SqliteMemoryStore needs SQLite with FTS5, which Node.js ${MEMORY_MIN_NODE_VERSION} and newer include. This is Node.js ${process.version}. Upgrade Node.js to ${MEMORY_MIN_NODE_VERSION} or newer.`,
        );
      }
      this.db.exec('PRAGMA busy_timeout = 5000');
      if (!options.readOnly && path !== ':memory:') {
        this.db.exec('PRAGMA journal_mode = WAL');
        if (isPrivate) {
          // The WAL and shared-memory files hold the same data as the database.
          for (const suffix of ['', '-wal', '-shm']) {
            if (existsSync(path + suffix)) restrictToOwner(path + suffix, 0o600);
          }
        }
      }
      this.db.exec('PRAGMA foreign_keys = ON');
      if (options.readOnly) {
        const { user_version: version } = this.db.prepare('PRAGMA user_version').get()!;
        if (version !== MEMORY_SQLITE_SCHEMA_VERSION) {
          throw new Error(
            'Read-only memory requires the current SQLite schema. Open it in write mode with a compatible version first.',
          );
        }
      } else {
        this.migrate();
      }
    } catch (error) {
      try {
        db?.close();
      } catch {
        // Preserve the error that caused initialization to fail.
      }
      const sqliteError = error as { code?: string; errcode?: number } | null;
      // Extended SQLite result codes keep their primary result code in the low byte.
      const SQLITE_READONLY = 8;
      if (
        options.readOnly &&
        sqliteError?.code === 'ERR_SQLITE_ERROR' &&
        typeof sqliteError.errcode === 'number' &&
        (sqliteError.errcode & 0xff) === SQLITE_READONLY
      ) {
        throw new ReadOnlyMemoryOpenError(
          'Cannot open the memory database in read-only mode. A WAL database may need readable -wal and -shm files or a directory where SQLite can create them.',
          error,
        );
      }
      throw error;
    }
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
      const orphans = () => this.db.prepare('PRAGMA foreign_key_check').all().length;
      // Versions 4 and 6 rebuild tables that others point at. SQLite ignores this pragma inside a transaction.
      this.db.exec('PRAGMA foreign_keys = OFF');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        // Re-read under the write lock: another process may have migrated first.
        const current = Number(
          (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
        );
        if (current < 1) {
          this.db.exec(SCHEMA_V1);
        }
        if (current < 2) {
          this.db.exec(SCHEMA_V2_COLUMNS);
          memoryV2Backfill(this.db);
          this.db.exec(SCHEMA_V2_INDEXES);
        }
        if (current < 3) {
          this.db.exec(SCHEMA_V3);
        }
        if (current < 4) {
          const before = orphans();
          this.db.exec(SCHEMA_V4);
          if (orphans() > before) {
            throw new Error('The memory database upgrade would lose links. Nothing was changed.');
          }
        }
        if (current < 5) {
          this.db.exec(SCHEMA_V5);
        }
        if (current < 6) {
          const before = orphans();
          this.db.exec(SCHEMA_V6);
          if (orphans() > before) {
            throw new Error(
              'The memory database upgrade would lose citations. Nothing was changed.',
            );
          }
        }
        this.db.exec(`PRAGMA user_version = ${MEMORY_SQLITE_SCHEMA_VERSION}`);
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      } finally {
        this.db.exec('PRAGMA foreign_keys = ON');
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

  async transaction<T>(_workspaceId: string, fn: (tx: MemoryBackend) => Promise<T>): Promise<T> {
    if (this.depth > 0) {
      return fn(this);
    }
    // IMMEDIATE takes the write lock up front, so two processes on one file serialise.
    // Within a process, the store runs one operation at a time (concurrency 'serial').
    this.db.exec('BEGIN IMMEDIATE');
    this.depth += 1;
    try {
      const result = await fn(this);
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

  getRecordByNumber(workspaceId: string, number: number): MemoryRecord | null {
    const row = this.prepare(
      'SELECT * FROM memory_records WHERE workspace_id = ? AND number = ?',
    ).get(workspaceId, number);
    return row ? toRecord(row) : null;
  }

  allocateRecordNumber(workspaceId: string): number {
    // Runs inside the engine's BEGIN IMMEDIATE transaction, which holds the write lock.
    const row = this.prepare(
      `INSERT INTO memory_workspace_counters (workspace_id, next_number)
         VALUES (?, COALESCE((SELECT MAX(number) FROM memory_records WHERE workspace_id = ?), 0) + 2)
         ON CONFLICT (workspace_id) DO UPDATE SET next_number = next_number + 1
         RETURNING next_number - 1 AS number`,
    ).get(workspaceId, workspaceId) as { number: number };
    return Number(row.number);
  }

  listRevisionAgents(workspaceId: string): Array<{ agentConnectionId: string; name: string }> {
    return this.all(
      `SELECT agent_connection_id AS id, actor_name AS name FROM memory_record_revisions r
        WHERE workspace_id = ? AND agent_connection_id IS NOT NULL
          AND created_at = (SELECT MAX(created_at) FROM memory_record_revisions
                             WHERE workspace_id = r.workspace_id
                               AND agent_connection_id = r.agent_connection_id)
        GROUP BY agent_connection_id`,
      workspaceId,
    ).map((row) => ({ agentConnectionId: row.id as string, name: row.name as string }));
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
    if (query.projectId === null) {
      where.push('project_id IS NULL');
    } else if (query.projectId !== undefined) {
      where.push('project_id = ?');
      params.push(query.projectId);
    }
    if (!query.includeArchived) where.push('archived_at IS NULL');
    return this.all(`SELECT * FROM memory_project_sprints WHERE ${where.join(' AND ')}`, ...params)
      .map(toSprint)
      .sort(compareSprints);
  }

  getHub(workspaceId: string, recordId: string): MemoryHub | null {
    const row = this.prepare(
      'SELECT * FROM memory_hubs WHERE workspace_id = ? AND record_id = ?',
    ).get(workspaceId, recordId);
    return row ? toHub(row) : null;
  }

  upsertHub(hub: MemoryHub): void {
    this.prepare(
      `INSERT INTO memory_hubs
         (workspace_id, record_id, slug, display_order, added_at,
          added_by_agent_connection_id, added_by_user_id, added_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, record_id) DO UPDATE SET
         slug = excluded.slug,
         display_order = excluded.display_order,
         added_at = excluded.added_at,
         added_by_agent_connection_id = excluded.added_by_agent_connection_id,
         added_by_user_id = excluded.added_by_user_id,
         added_by_name = excluded.added_by_name`,
    ).run(
      hub.workspaceId,
      hub.recordId,
      hub.slug,
      hub.displayOrder,
      hub.addedAt.toISOString(),
      hub.addedByAgentConnectionId,
      hub.addedByUserId ?? null,
      hub.addedByName,
    );
  }

  deleteHub(workspaceId: string, recordId: string): void {
    this.prepare('DELETE FROM memory_hubs WHERE workspace_id = ? AND record_id = ?').run(
      workspaceId,
      recordId,
    );
  }

  listHubs(workspaceId: string): MemoryHub[] {
    return this.all('SELECT * FROM memory_hubs WHERE workspace_id = ?', workspaceId)
      .map(toHub)
      .sort(compareHubs);
  }

  getFile(workspaceId: string, id: string): WorkspaceFile | null {
    const row = this.prepare('SELECT * FROM workspace_files WHERE id = ? AND workspace_id = ?').get(
      id,
      workspaceId,
    );
    return row ? toFile(row) : null;
  }

  getFileByHash(workspaceId: string, sha256: string): WorkspaceFile | null {
    const row = this.prepare(
      'SELECT * FROM workspace_files WHERE workspace_id = ? AND sha256 = ?',
    ).get(workspaceId, sha256);
    return row ? toFile(row) : null;
  }

  getExternalFileByUrl(workspaceId: string, normalizedSourceUrl: string): WorkspaceFile | null {
    const row = this.prepare(
      `SELECT * FROM workspace_files
        WHERE workspace_id = ? AND storage_kind = 'external' AND normalized_source_url = ?`,
    ).get(workspaceId, normalizedSourceUrl);
    return row ? toFile(row) : null;
  }

  insertFile(file: WorkspaceFile): void {
    this.prepare(insertSql('workspace_files', FILE_COLUMNS)).run(named(fileRow(file)));
  }

  setFileArchive(workspaceId: string, id: string, archive: WorkspaceFileArchive): void {
    this.prepare(
      `UPDATE workspace_files
          SET archived_at = ?, archived_by_agent_connection_id = ?, archived_by_name = ?,
              archived_by_user_id = ?, archived_reason = ?
        WHERE id = ? AND workspace_id = ?`,
    ).run(
      iso(archive.archivedAt),
      archive.archivedByAgentConnectionId,
      archive.archivedByName,
      archive.archivedByUserId ?? null,
      archive.archivedReason,
      id,
      workspaceId,
    );
  }

  findFiles(workspaceId: string, find: FileFind): WorkspaceFile[] {
    const where = ['workspace_id = ?'];
    const params: SQLInputValue[] = [workspaceId];
    if (!find.includeArchived) where.push('archived_at IS NULL');
    if (find.ids !== undefined) {
      if (find.ids.length === 0) return [];
      where.push(`id IN (${find.ids.map(() => '?').join(', ')})`);
      params.push(...find.ids);
    }
    if (find.storageKind !== undefined) {
      where.push('storage_kind = ?');
      params.push(find.storageKind);
    }
    if (find.hostProvider !== undefined) {
      where.push('host_provider = ?');
      params.push(find.hostProvider);
    }
    if (find.after) {
      const at = find.after.createdAt.toISOString();
      where.push('(created_at < ? OR (created_at = ? AND id < ?))');
      params.push(at, at, find.after.id);
    }
    // SQLite only folds the case of ASCII, so words are matched here, with the
    // tag and type; then the limit has to wait for them.
    const limitInSql = find.limit !== undefined && !find.terms && !find.tag && !find.mimeType;
    if (limitInSql) params.push(find.limit!);
    return this.all(
      `SELECT * FROM workspace_files WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC, id DESC${limitInSql ? ' LIMIT ?' : ''}`,
      ...params,
    )
      .map(toFile)
      .filter((file) => fileMatches(file, find))
      .slice(0, find.limit);
  }

  insertFileCitation(citation: FileCitation): void {
    this.prepare(insertSql('workspace_file_citations', FILE_CITATION_COLUMNS)).run(
      named(fileCitationRow(citation)),
    );
  }

  updateFileCitation(citation: FileCitation): void {
    this.prepare(updateSql('workspace_file_citations', FILE_CITATION_COLUMNS)).run(
      named(fileCitationRow(citation)),
    );
  }

  listFileCitations(workspaceId: string, query: FileCitationQuery = {}): FileCitation[] {
    const where = ['workspace_id = ?'];
    const params: SQLInputValue[] = [workspaceId];
    if (query.activeOnly !== false) where.push('removed_at IS NULL');
    if (query.recordId !== undefined) {
      where.push('record_id = ?');
      params.push(query.recordId);
    }
    if (query.fileId !== undefined) {
      where.push('file_id = ?');
      params.push(query.fileId);
    }
    return this.all(
      `SELECT * FROM workspace_file_citations WHERE ${where.join(' AND ')}
        ORDER BY created_at ASC, id ASC`,
      ...params,
    ).map(toFileCitation);
  }

  close(): void {
    this.statements.clear();
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}

/**
 * Where the Files of a database keep their bytes: a folder next to it, named
 * after it (`memory.db` has `memory-files`). In memory for ':memory:'.
 */
export function defaultBlobStore(
  path: string,
  options: { privateFiles?: boolean; readOnly?: boolean } = {},
): BlobStore {
  if (path === ':memory:') return new MemoryBlobStore();
  return new LocalBlobStore({
    dir: `${path.replace(/\.db$/, '')}-files`,
    privateFiles: isPrivatePath(path, options.privateFiles),
    ...(options.readOnly ? { readOnly: true } : {}),
  });
}

export interface SqliteMemoryStoreOptions extends LocalMemoryStoreOptions {
  /** Database file, or ':memory:'. Defaults to `defaultMemoryDbPath()`. */
  path?: string;
  /**
   * Make the folder 0700 and the database files 0600. Default: true when the
   * file is inside `$UNISOUL_HOME` or `~/.unisoul`.
   */
  privateFiles?: boolean;
  /** Open an existing current-schema database without writes, migrations or chmod. */
  readOnly?: boolean;
}

/** A MemoryStore in one SQLite file. Safe to open from several processes at once. */
export class SqliteMemoryStore extends LocalMemoryStore {
  readonly path: string;

  constructor(options: SqliteMemoryStoreOptions = {}) {
    const path = options.path ?? defaultMemoryDbPath();
    super(
      new SqliteBackend(path, { privateFiles: options.privateFiles, readOnly: options.readOnly }),
      { ...options, blobs: options.blobs ?? defaultBlobStore(path, options) },
    );
    this.path = path;
  }
}
