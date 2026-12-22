# Changelog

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
