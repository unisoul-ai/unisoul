/** The version 1 memory schema, frozen, for upgrade tests. */
export const MEMORY_V1_SCHEMA = `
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
