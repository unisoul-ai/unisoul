# Changelog

## 0.2.0-beta.0

- First release: projects, tasks, notes and decisions with revisions, archive and unarchive, links (`contains`, `depends_on`, `related_to`), sprints and full-text search.
- `MemoryStore` interface with `SqliteMemoryStore` (one file, `node:sqlite`, FTS5) and `InMemoryMemoryStore`.
- Transport-agnostic `memory` and `memory_write` tool definitions and handler.
