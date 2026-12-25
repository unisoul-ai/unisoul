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

### Agent rules for a repository

```sh
unisoul schema                                  # print the block
unisoul schema --write .                        # add or update it in ./AGENTS.md
unisoul schema --client all --write .           # AGENTS.md and CLAUDE.md
unisoul schema --check                          # exit 1 when ./AGENTS.md is missing it or out of date
```

`unisoul schema` writes the rules that tell Agents when to read Knowledge, update Projects and write back. They sit between `<!-- unisoul:schema:start -->` and `<!-- unisoul:schema:end -->`; text outside those lines is never changed, and running it again changes nothing until the rules do. `--client` picks the file: `agents` (default) and `cursor` use `AGENTS.md`, `claude` uses `CLAUDE.md`, `all` uses both. `--hosted` uses the hosted connector's tool names, so pass it to `--check` too. `--check` never writes, even with `--write <dir>`, which then only names the folder.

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
unisoul memory show DEV-12                      # any id also takes a ref: DEV-12, #12 or 12
unisoul memory sprints --status current
unisoul memory board current --project <project-id>
```

Memory lives in `memory.db` in the library root (`--home`, `UNISOUL_HOME` or `~/.unisoul`); `--db <path>` or `UNISOUL_MEMORY_DB` picks another file. It is the same memory the MCP server's `memory` tools use, so you can see and correct what your Agents wrote. `update` (alias `write`) needs the revision you last read. `link --replace-parent` takes `--status` when the project a task moves to does not use its current status. Add `--json` to any memory command for machine-readable output.

### Edit memory in a local Markdown vault

```sh
unisoul memory export --vault ./memory-vault
unisoul memory import --vault ./memory-vault
unisoul memory import --vault ./memory-vault --apply --reason "Reviewed local edits"
```

Export writes plaintext into a new or empty directory. Keep it private if your memory contains personal or sensitive information. Each record uses its ID as the filename. Project records and their children sit in `project-<id>` folders. Front matter carries the ID, revision, ref, type, title, status, tags, aliases (the current ref), fields and links. The Markdown body preserves your text and adds a generated wikilink footer for linked records.

Import previews creates, updates and unchanged files. With `--apply`, up to 100 changes commit in one batch. Existing records must match their stored revision before edits can apply. Edit the title, status, tags, fields or body, leaving the generated footer and record metadata intact. Use the usual memory commands to change links, parents or archive status. A task takes the statuses of the project it is in, including ones you add to that project's `fields.statuses` in the same import. To swap a status that tasks still use for a new one, import twice: add the new status and move the tasks, then remove the old one. A stale or unknown ID requires a fresh export and review. Removing a file does not delete a record.

For a new note, create a Markdown file at the vault root with front matter like this. Put it in an existing `project-<id>` folder to assign it to that project.

```markdown
---
type: note
title: Example note
tags: [example]
---

This is the note body.
```

A file without an ID creates a new record on each apply. After applying new files, export to a fresh directory to get their IDs before the next import. Import reads only the root and its direct project folders, skips symlinks and limits each file to 1 MiB. Keep the vault directory stable while the CLI runs. This workflow edits the originating local database and does not restore IDs or links into another database.

### Agent Handoff

```sh
# A Claude Code routine (experimental). The token comes from the environment, never a flag.
UNISOUL_ROUTINE_TOKEN=... unisoul handoff targets add --agent nightly-routine \
  --provider claude-routine --fire-url https://api.anthropic.com/v1/claude_code/routines/trig_.../fire
unisoul handoff grants add <target-id> claude-code       # the Agent allowed to hand it tasks
unisoul handoff webhook set claude-code http://localhost:8787/results   # prints the signing secret once
unisoul handoff dispatch <target-id> --as claude-code --title "Fix the flaky test" --instructions "..."
unisoul handoff list
unisoul handoff show <task-id>
unisoul handoff report <task-id> --status succeeded --summary "Fixed" --pr-url https://github.com/...
```

Tasks live in `handoff.db` in the library root (`--db` or `UNISOUL_HANDOFF_DB` picks another file); tokens and signing secrets live owner-only in `handoff-secrets/`. `--provider webhook` wakes any runner with a signed `dispatch_task.wake` POST instead, and prints that target's signing secret once. `report` records a result on the runner's behalf. `dispatch`, `report` and `tick` also time out overdue tasks and send due result webhooks. See [`@unisoul-ai/handoff`](../handoff).

Exit codes: `0` success, `1` failure (validation errors, revoked version, source-fetch-only skill, memory errors such as `revision_conflict`, handoff errors such as `task_closed`), `2` usage error.

From a checkout: `pnpm --filter @unisoul-ai/cli build && node packages/cli/dist/bin.js --help`.
