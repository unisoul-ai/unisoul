# Changelog

## 0.2.0

- New `memory` and `memory_write` tools: shared projects, tasks, notes and decisions with revisions, links, sprints and search, from `@unisoul-ai/memory`. Stored in `memory.db` inside the library root, or `UNISOUL_MEMORY_DB`. The database is opened on first use.
- Memory writes are recorded as the host named in `initialize` (`clientInfo`).
- The server instructions tell Agents when to read and write memory.

## 0.1.1

- Directory tools default to the hosted directory at `https://api.unisoul.ai` when `UNISOUL_DIRECTORY_URL` is not set. `UNISOUL_DIRECTORY_FIXTURES=1` still works offline.
- `directory_not_configured` is now returned only when an embedder passes `config.directory = { mode: 'none' }`.
- Depends on `@unisoul-ai/directory-client` 0.1.1.

## 0.1.0

- First release.
