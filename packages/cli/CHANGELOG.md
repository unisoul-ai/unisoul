# Changelog

## 0.3.12 - 2026-12-31

- **`unisoul schema` and `unisoul mcp` (#68).** Both give Agents the new guidance from `@unisoul-ai/memory` 0.3.12: Unisoul is the default for plans, tasks, sprints, specs and docs (see that changelog). Run `unisoul schema` again to refresh a block you already added.

## 0.3.11 - 2026-12-29

- **Handoff refusals (#66).** `unisoul handoff dispatch` suggests granting the sender only when the refusal is `not_granted`.
- Uses `@unisoul-ai/handoff` and `@unisoul-ai/mcp-local` 0.3.11: `dispatch_task` in `unisoul mcp` takes a target by name (see those changelogs). `handoff.db` is upgraded when it is opened, and older `unisoul` versions then refuse to open it.

## 0.3.10 - 2026-12-29

- Uses `@unisoul-ai/mcp-local` and `@unisoul-ai/memory` 0.3.10: `unisoul mcp` returns images and local file paths from `file_content` (see those changelogs). No other changes.

## 0.3.9 - 2026-12-27

- **`unisoul tools` (#61, #62, `TOOLS-827`, `TOOLS-828`).** `unisoul tools search`, `inspect`, `run` and `usage` find and run Unisoul Tools. The six free SEO and answer engine tools run on your machine with no account; add `--local` to stay local even when `UNISOUL_API_KEY` is set. With `UNISOUL_API_KEY`, commands use the hosted Unisoul Tools API, and `usage` shows the runs counted against your key. `--json` and `--api-url` are supported.
- Uses `@unisoul-ai/tools` 0.3.9 (see that changelog).

## 0.3.8 - 2026-12-27

- **Vault export and import of external Files (#59, `DEV-822`).** `files/manifest.json` lists external Files without writing a file (`storage_kind: external`, null `path`, `sha256` and `size_bytes`) and records `host_provider`, `host_location` and `external_id`. A manifest with external Files is `version` 2; without any it stays `version` 1, so older CLIs can read it, and version 1 still imports. Repeat imports add nothing.
- Uses `@unisoul-ai/memory` 0.3.8 (see that changelog). Opening `memory.db` upgrades it to schema 6.

## 0.3.7 - 2026-12-26

- **Three-folder vault export and import (#57, `BRAIN-772`).** `unisoul memory export` / `import --vault` now write `files/` (File bytes plus `manifest.json` with details, SHA-256 hashes and archive state), `knowledge/` (Knowledge Hubs and Knowledge-space records, plus a generated `<hub>/index.md`) and `projects/<project>/` (a project, its records and sprints). Project-space records in no project go directly in `projects/`, and records whose store does not report a space go to `other/`. Import checks each File against its SHA-256 before writing anything, reuses Files the workspace already has by hash, restores archive state and adds missing citations. Older root and `project-<uuid>/` vaults still import.
- **`unisoul schema` describes Files (#57).** The local schema block now documents the Files pillar. Hosted output is unchanged.
- Uses `@unisoul-ai/memory` 0.3.7 (see that changelog). Opening `memory.db` upgrades it to schema 5.

## 0.3.6 - 2026-12-26

- Uses `@unisoul-ai/mcp-local` and `@unisoul-ai/memory` 0.3.6 (see those changelogs). Opening `memory.db` upgrades it to schema 4.

## 0.3.5 - 2026-12-26

- **`unisoul schema` (#51).** Prints the rules that tell Agents when to read Knowledge, update Projects and write back, as a Markdown block between `<!-- unisoul:schema:start -->` and `<!-- unisoul:schema:end -->`. `--write <dir>` inserts or replaces only that block in `AGENTS.md` and/or `CLAUDE.md`; text outside the markers is never changed, and running it again changes nothing until the rules do. `--client` picks `agents` (default), `cursor`, `claude` or `all`. `--hosted` uses the hosted connector's tool names. `--check` writes nothing and exits 1 when the block is missing or out of date. Broken markers and files that are not UTF-8 are refused before anything is written.
- Uses `@unisoul-ai/mcp-local` 0.3.5 (see that changelog).

## 0.3.4 - 2026-12-25

- **Markdown vault export and import.** `unisoul memory export --vault <dir>` writes each record as a Markdown file with YAML front matter (ID, revision, ref, type, title, status, tags, aliases, fields and links), with project records and their children in `project-<id>` folders. `unisoul memory import --vault <dir>` previews creates, updates and unchanged files without writing; `--apply --reason "..."` commits up to 100 changes in one batch, and existing records must match their stored revision. New files without an ID create records. Removing a file does not delete a record. Import reads only the vault root and its direct project folders, skips symlinks and limits each file to 1 MiB. See the README.
- Vault import checks each task against the statuses of the project it is in, including ones added to that project's `fields.statuses` in the same import.
- `unisoul memory link --replace-parent` takes `--status` when the project a task moves to does not use its current status.
- Uses `@unisoul-ai/mcp-local` 0.3.4 (see that changelog).

## 0.3.3 - 2026-12-22

- Uses `@unisoul-ai/mcp-local` 0.3.3: `unisoul mcp` picks up Knowledge Hubs (the `add_company_hub`, `remove_company_hub` and `hubs` actions) and the `unisoul://workspace/context` resource (see that changelog and the `@unisoul-ai/memory` one). Opening `memory.db` upgrades it to schema 3. No other changes.

## 0.3.2 - 2026-12-21

- Uses `@unisoul-ai/mcp-local` 0.3.2: `unisoul mcp` picks up the new `sprint_view` tool and the MCP Apps sprint board View (see that changelog). No other changes.

## 0.3.1

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.0

- Uses `@unisoul-ai/memory` 0.3.0: the memory tools pick up its changes (see that changelog). No other changes.

## 0.2.1

- Depends on `@unisoul-ai/handoff` 0.2.1, so the `dispatch_task` tool can return `retry_after_ms` when a store enforces fire caps (the local stores do not). Otherwise released unchanged with the other packages.

## 0.2.0

0.2.0 and 0.3.0 were tagged in this changelog but never published; their changes are folded in here. All `@unisoul-ai` packages are now released together at one version, starting with 0.2.0.

- New `unisoul memory` commands: `list`, `search`, `show`, `add`, `update` (alias `write`), `archive`, `unarchive` and `link`, on the same database the MCP server's memory tools use. `--db` or `UNISOUL_MEMORY_DB` picks another file.
- New `unisoul handoff` commands: `targets add|list|remove|token`, `grants add|remove|list`, `webhook set|remove|test`, `dispatch`, `list`, `show`, `report` and `tick`, on the same database the MCP server's handoff tools use.
- `unisoul memory` takes refs (`DEV-12`, `#12`) wherever it takes an id, shows refs in `list`, `show` and write output, and takes `--key` on `add` and `update`.
- New `unisoul memory sprints` and `unisoul memory board`.
- The CLI hides Node's `SQLite is an experimental feature` warning; other warnings still print.
- Requires Node.js 22.16 or later (was 22.14) for the built-in SQLite store.
- Depends on `@unisoul-ai/directory-client`, `@unisoul-ai/engine`, `@unisoul-ai/mcp-local`, `@unisoul-ai/memory`, `@unisoul-ai/handoff` and `@unisoul-ai/handoff-protocol` 0.2.0.

### Security

- `unisoul memory` keeps `memory.db` owner-only inside `$UNISOUL_HOME` or `--home`; a `--db` path elsewhere is left alone.

## 0.1.1

- Directory commands default to the hosted directory at `https://api.unisoul.ai` when neither `--base-url` nor `UNISOUL_DIRECTORY_URL` is set. `--fixtures` still works offline.
- `unisoul mcp` passes the same default to the local MCP server.
- Help and the unreachable-directory message no longer say the public directory API is not served.
- Depends on `@unisoul-ai/directory-client` and `@unisoul-ai/mcp-local` 0.1.1.

## 0.1.0

- First release.
