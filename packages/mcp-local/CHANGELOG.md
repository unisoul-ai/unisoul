# Changelog

## Unreleased

- The memory tools gain refs (`DEV-12`), workspace sprints, `board`, `assignees`, `sprint_merge`, `batch`, sprint labels, linked assignees, `priority=none` and `body_format=notion`, from `@unisoul-ai/memory`. The write tool documents which arguments each action needs.
- `UNISOUL_MEMORY_WEB_URL` adds `url` links to memory responses.

### Security

- The memory database is owner-only inside the library root (`UNISOUL_HOME`), like the handoff database.

## 0.3.0

- New Agent Handoff tools from `@unisoul-ai/handoff`: `dispatch_task`, `get_dispatch_task`, `read_task` and `report_result`. Stored in `handoff.db` inside the library root, or `UNISOUL_HANDOFF_DB`; tokens and secrets owner-only in `handoff-secrets/`. The database is opened, and the local runner started, on first use.
- `UNISOUL_AGENT_ID` names this server's Agent for grants; the default is the host's `clientInfo.name`.
- The server instructions describe the handoff tools.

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
