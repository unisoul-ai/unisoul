/** The Files tables as schema version 5 made them (0.3.7). Never change this. */
export const MEMORY_V5_FILES_SCHEMA = `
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
