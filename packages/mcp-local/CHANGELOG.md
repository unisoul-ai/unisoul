# Changelog

## 0.3.12 - 2026-12-31

- **Unisoul is the default for plans and docs (#68).** The server instructions and the workspace context resource carry the new Agent guidance from `@unisoul-ai/memory` 0.3.12 (see that changelog).

## 0.3.11 - 2026-12-29

- **Hand off by name (#66).** `dispatch_task` takes `target` (a name, slug or id) as well as `target_id`, and refuses a dispatch that would wake the caller itself or start a loop between two Agents.
- Uses `@unisoul-ai/handoff` 0.3.11 (see that changelog). It upgrades `handoff.db`, which older versions then refuse to open.

## 0.3.10 - 2026-12-29

- **Images and local paths from `file_content` (#64).** `memory` with `action=file_content` returns a PNG, JPEG, WebP, GIF or AVIF image of up to 5 MiB as an MCP `image` block after the JSON text, without `structuredContent`. For video, audio, PDF, larger images and other types it returns `local_path` and `file_uri`, so the Agent can open the stored bytes itself; they are for reading only. Archived Files give neither.
- Uses `@unisoul-ai/memory` 0.3.10 (see that changelog).

## 0.3.9 - 2026-12-27

- **`tools_search`, `tools_inspect` and `tools_run` (#61, #62, `TOOLS-827`, `TOOLS-828`).** The local MCP server offers three fixed tools over the Unisoul Tools catalog, each with an optional `local` argument. Search and inspect never need a key. Free SEO and answer engine tools run on this machine; hosted tools need `UNISOUL_API_KEY`.
- Uses `@unisoul-ai/tools` 0.3.9 (see that changelog).

## 0.3.8 - 2026-12-27

- **`link_file` on the local server (#59, `DEV-822`).** The local MCP server offers `link_file` and the hosting arguments and filters of the File actions (see the `@unisoul-ai/memory` changelog). Opening `memory.db` upgrades it to schema 6.

## 0.3.7 - 2026-12-26

- **File actions on the local server (#56, `BRAIN-770`).** The local MCP server offers the ten File actions and turns the Files pillar on in its instructions (see the `@unisoul-ai/memory` changelog). Opening `memory.db` upgrades it to schema 5.

## 0.3.6 - 2026-12-26

- Uses `@unisoul-ai/memory` 0.3.6: derived `space` (`knowledge` vs `project`), per-hub `hub_index`, wikilinks (`mentions`), `aliases`, `person`/`concept`/`source` types, `references`/`supersedes` links, and `backlinks`, `neighbours`, `graph`, `path`, and `lint` actions (see that changelog). Opening `memory.db` upgrades it to schema 4.

## 0.3.5 - 2026-12-26

- **Instructions open with the workspace rules (#51).** The server instructions start with the lead block and the full rules from `@unisoul-ai/memory`, so hosts that cut long instructions still show them. They replace the "Shared memory" paragraph and the separate Knowledge Hub line.
- `unisoul://workspace/context` is the workspace on one page: how to use it, the Knowledge Hubs, active projects and current sprints, and what to write back, capped at 6 KB. Its description is `WORKSPACE_CONTEXT_DESCRIPTION`.
- Uses `@unisoul-ai/memory` 0.3.5: `memory` `action=hubs` also returns active projects and current sprints, search takes `hub=exclude|only`, and hub records link to `/my-anything/knowledge/<id>` (see that changelog).

## 0.3.4 - 2026-12-25

- `sprint_view` shows a sprint's tasks in columns by status: the default six, or the statuses the project defines. Its text summary counts each column by the column's label, and its description says so.
- Uses `@unisoul-ai/memory` 0.3.4: `memory` and `memory_write` accept a project's own task statuses (see that changelog).

## 0.3.3 - 2026-12-22

- **Knowledge Hubs.** `memory_write` takes `add_company_hub` and `remove_company_hub` (also inside `batch`), `memory` takes `action=hubs`, and `get` returns `is_company_hub`. These come from `@unisoul-ai/memory`; see that changelog.
- New resource `unisoul://workspace/context` (`text/markdown`): the workspace's Knowledge Hubs with a summary and the linked records of each. With one hub it includes the hub's full text; with none it explains how to add one. `resources/list` now lists it after the sprint board View, and `resources/read` serves it. Any other URI is still `-32002`.
- The server instructions tell Agents to read the Knowledge Hubs before company, product or marketing work.
- Opening `memory.db` upgrades it to schema 3 (see the memory changelog). An older version of this server cannot open the file afterwards.
- For embedders: new exports `WORKSPACE_CONTEXT_URI`, `WORKSPACE_CONTEXT_MIME_TYPE` and `WORKSPACE_CONTEXT_RESOURCE`.

- Tests and docs only, no change to the package: an MCP Apps host test (`tests/apps-host`) runs the built server on stdio and drives the sprint board View through the host side of `@modelcontextprotocol/ext-apps`. The first host compatibility matrix is in [docs/mcp-apps-compatibility.md](../../docs/mcp-apps-compatibility.md).

## 0.3.2 - 2026-12-21

- New read-only tool `sprint_view`: a sprint as a board. Arguments: `sprint` (`active` by default, `next` or a slug), `sprint_id`, `project_id`. It returns the board as `structuredContent` (a `SprintView` v1) and a short text summary as `content`. It reads the same board as `memory` with `action=board`.
- MCP Apps: `initialize` now also advertises `resources` and the `io.modelcontextprotocol/ui` extension. `sprint_view` points at the sprint board View with `_meta.ui.resourceUri`. New methods `resources/list`, `resources/templates/list` and `resources/read`; `resources/read` serves the View at `ui://unisoul/sprint-board-v1.html` and answers any other URI with `-32002`. Hosts that do not use MCP Apps see one more tool and nothing else changes.
- The View and the `SprintView` mapper are inlined from `@unisoul-ai/views` at build time (`dist/views.js`). The package has no dependency on `@unisoul-ai/views`.
- The server instructions mention `sprint_view`.
- For embedders: new export `MCP_APPS_EXTENSION_ID`.

## 0.3.1

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.0

- Uses `@unisoul-ai/memory` 0.3.0: the memory tools pick up its changes (see that changelog). No other changes.

## 0.2.1

- Depends on `@unisoul-ai/handoff` 0.2.1, so the `dispatch_task` tool can return `retry_after_ms` when a store enforces fire caps (the local stores do not). Otherwise released unchanged with the other packages.

## 0.2.0

0.2.0 and 0.3.0 were tagged in this changelog but never published; their changes are folded in here. All `@unisoul-ai` packages are now released together at one version, starting with 0.2.0.

- New `memory` and `memory_write` tools: shared projects, tasks, notes and decisions with revisions, links, sprints and search, from `@unisoul-ai/memory`. Stored in `memory.db` inside the library root, or `UNISOUL_MEMORY_DB`. The database is opened on first use.
- Memory writes are recorded as the host named in `initialize` (`clientInfo`).
- The server instructions tell Agents when to read and write memory.
- New Agent Handoff tools from `@unisoul-ai/handoff`: `dispatch_task`, `get_dispatch_task`, `read_task` and `report_result`. Stored in `handoff.db` inside the library root, or `UNISOUL_HANDOFF_DB`; tokens and secrets owner-only in `handoff-secrets/`. The database is opened, and the local runner started, on first use.
- `UNISOUL_AGENT_ID` names this server's Agent for grants; the default is the host's `clientInfo.name`.
- The server instructions describe the handoff tools.
- The memory tools gain refs (`DEV-12`), workspace sprints, `board`, `assignees`, `sprint_merge`, `batch`, sprint labels, linked assignees, `priority=none` and `body_format=notion`, from `@unisoul-ai/memory`. The write tool documents which arguments each action needs.
- `UNISOUL_MEMORY_WEB_URL` adds `url` links to memory responses.
- For embedders: new export `memoryActorFromClientInfo`; `LocalMcpServerOptions` takes `memory`, `handoff` and `handoffRunnerIntervalMs`; `LocalMcpConfig` takes optional `memoryDb`, `memoryWebBaseUrl`, `handoffDb`, `handoffSecretsDir` and `agentId`. `LocalMcpServer` gains `close()`, which callers should await when done (a custom implementation of the interface must add it), and `runStdioServer` closes the server when its input ends.
- Requires Node.js 22.16 or later (was 22.14) for the built-in SQLite store.
- Depends on `@unisoul-ai/directory-client`, `@unisoul-ai/engine`, `@unisoul-ai/knowledge`, `@unisoul-ai/persona-spec`, `@unisoul-ai/memory` and `@unisoul-ai/handoff` 0.2.0.

### Security

- The memory database is owner-only inside the library root (`UNISOUL_HOME`), like the handoff database.

## 0.1.1

- Directory tools default to the hosted directory at `https://api.unisoul.ai` when `UNISOUL_DIRECTORY_URL` is not set. `UNISOUL_DIRECTORY_FIXTURES=1` still works offline.
- `directory_not_configured` is now returned only when an embedder passes `config.directory = { mode: 'none' }`.
- Depends on `@unisoul-ai/directory-client` 0.1.1.

## 0.1.0

- First release.
