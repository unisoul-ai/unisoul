/** The version 3 memory schema (0.3.5), frozen, for upgrade tests. */
export const MEMORY_V3_SCHEMA = `
CREATE TABLE memory_records (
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
  sprint_id TEXT, number INTEGER, key TEXT
  CHECK (key IS NULL OR (length(key) BETWEEN 2 AND 6 AND key GLOB '[A-Z]*' AND key NOT GLOB '*[^A-Z0-9]*')), assignee_user_id TEXT, assignee_agent_connection_id TEXT
  CHECK (assignee_user_id IS NULL OR assignee_agent_connection_id IS NULL),
  UNIQUE (id, workspace_id)
);
CREATE INDEX memory_records_list_idx
  ON memory_records (workspace_id, type, archived_at, updated_at DESC);
CREATE INDEX memory_records_sprint_idx ON memory_records (sprint_id);
CREATE TABLE memory_record_revisions (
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
CREATE TABLE memory_links (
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
CREATE UNIQUE INDEX memory_links_active_uniq
  ON memory_links (from_id, to_id, link_type) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX memory_links_single_parent_uniq
  ON memory_links (to_id) WHERE link_type = 'contains' AND removed_at IS NULL;
CREATE INDEX memory_links_to_idx ON memory_links (workspace_id, to_id);
CREATE INDEX memory_links_from_idx ON memory_links (workspace_id, from_id);
CREATE VIRTUAL TABLE memory_records_fts USING fts5 (
  title, body, content = 'memory_records', content_rowid = 'rowid', tokenize = 'porter unicode61'
);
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
CREATE TABLE memory_workspace_counters (
  workspace_id TEXT PRIMARY KEY,
  next_number INTEGER NOT NULL CHECK (next_number >= 1)
);
CREATE TABLE "memory_project_sprints" (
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
CREATE UNIQUE INDEX memory_records_number_uniq
  ON memory_records (workspace_id, number);
CREATE UNIQUE INDEX memory_records_project_key_uniq
  ON memory_records (workspace_id, key) WHERE type = 'project' AND key IS NOT NULL;
CREATE TABLE memory_hubs (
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
CREATE UNIQUE INDEX memory_hubs_slug_uniq
  ON memory_hubs (workspace_id, slug) WHERE slug IS NOT NULL;
CREATE INDEX memory_hubs_list_idx
  ON memory_hubs (workspace_id, display_order, added_at);
`;
