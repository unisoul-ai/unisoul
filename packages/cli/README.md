# @unisoul-ai/cli

Small CLI on [`@unisoul-ai/engine`](../engine), [`@unisoul-ai/directory-client`](../directory-client) and [`@unisoul-ai/mcp-local`](../mcp-local).

## Install

```sh
npm install -g @unisoul-ai/cli      # or run it without installing: npx -y @unisoul-ai/cli --help
```

Node.js 22.16 or later. Licensed under Apache-2.0.

## Quickstart: use it from Claude Code or Cursor

`unisoul mcp` starts a local MCP server on stdin/stdout. Point your Agent at it:

```sh
# Claude Code
claude mcp add unisoul --env UNISOUL_DIRECTORY_FIXTURES=1 -- npx -y @unisoul-ai/cli mcp
```

```jsonc
// Cursor: .cursor/mcp.json in the project, or ~/.cursor/mcp.json
{
  "mcpServers": {
    "unisoul": {
      "command": "npx",
      "args": ["-y", "@unisoul-ai/cli", "mcp"],
      "env": { "UNISOUL_DIRECTORY_FIXTURES": "1" },
    },
  },
}
```

Your personas live under `~/.unisoul` (override with `UNISOUL_HOME`). Ask the Agent to list or create a persona to check it works.

## Commands

```sh
unisoul init launch-desk --name "Launch Desk" --mission "Ship each launch with a clear story." \
  --soul "Agree the date first." --skill launch-plan --app notion:works_with
unisoul validate launch-desk            # exit 0 when there are no errors; --json for machines

unisoul personas list --fixtures
unisoul personas fetch launch-desk --fixtures              # writes ./launch-desk/SOUL.md
unisoul skills fetch release-notes-writer --persona launch-desk --fixtures
unisoul listings list --fixtures

unisoul mcp                             # local MCP server on stdin/stdout for an Agent
```

`unisoul mcp` reads `UNISOUL_HOME` (default `~/.unisoul`) and the directory settings below, and also takes `--home <dir>`. Host config snippets for Claude Code and Cursor are in the [`@unisoul-ai/mcp-local` README](../mcp-local/README.md).

Directory commands call the hosted Unisoul directory at `https://api.unisoul.ai` by default. Point them at another origin with `--base-url` or `UNISOUL_DIRECTORY_URL` (the flag wins). Add `--fixtures` (or set `UNISOUL_DIRECTORY_FIXTURES=1`) to answer from the bundled contract fixtures offline.

```sh
unisoul skills fetch unisoul-knowledge --persona launch-desk   # hosted directory
```

### Memory

```sh
unisoul memory add project "Website relaunch"
unisoul memory add task "Write the launch post" --project <project-id> --priority high
unisoul memory list --type task --status not_started
unisoul memory search launch post
unisoul memory show <id> --history
unisoul memory update <id> --revision 1 --reason "Drafted" --status in_progress
unisoul memory link <note-id> <task-id> --link-type related_to
unisoul memory archive <id> --reason "Done with it"
```

Memory lives in `memory.db` in the library root (`--home`, `UNISOUL_HOME` or `~/.unisoul`); `--db <path>` or `UNISOUL_MEMORY_DB` picks another file. It is the same memory the MCP server's `memory` tools use, so you can see and correct what your Agents wrote. `update` (alias `write`) needs the revision you last read. Add `--json` to any memory command for machine-readable output.

Exit codes: `0` success, `1` failure (validation errors, revoked version, source-fetch-only skill, memory errors such as `revision_conflict`), `2` usage error.

From a checkout: `pnpm --filter @unisoul-ai/cli build && node packages/cli/dist/bin.js --help`.
