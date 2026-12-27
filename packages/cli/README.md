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

Export writes plaintext into a new or empty directory. Keep it private if your memory contains personal or sensitive information. A vault has three folders, one for each pillar of the workspace:

```text
files/                        raw sources: the bytes of every uploaded File
  manifest.json               their details, hashes and archive state
knowledge/
  <id>.md                     Knowledge Hubs and every other Knowledge record
  <hub>/index.md              a generated index of each hub, linked to its pages
projects/
  <project>/<id>.md           a project with its tasks, and its notes and decisions
  <project>/sprints/<sprint>.md
  <id>.md                     tasks, and notes marked as project work, that are in no project
  sprints/<sprint>.md         sprints that are not of one project
other/<id>.md                 records whose space the store does not say (the local store always does)
```

A record is in exactly one folder, chosen by its space (Knowledge or Project), so a person, concept or source is in `knowledge/` even when a project contains it. Folders are named after the title or the hub's slug. When two share a name, both get the start of their ID.

**Records.** Front matter carries the ID, revision, ref, type, title, status, tags, aliases (the current ref, then the record's own), fields and links, and for the records that have them `hub`, `sprint` and `files` (the Files it cites). The Markdown body keeps your text and wikilinks and adds a generated wikilink footer for linked records.

**Files.** `manifest.json` lists each File with its `path` in the folder, `id`, `sha256`, `size_bytes`, `filename`, `mime_type`, `source_url`, `title`, `summary`, `tags`, `created_at`, `created_by` and `archived` (null, or `at`, `by` and `reason`). Files that share a name get the start of their hash in `path`, and characters some systems refuse become `_`. `filename` is always the real name. `host_provider`, `host_location` and `external_id` say where the original is hosted; an uploaded File has only the ones that are set.

An external File (a link or a location) is only in the manifest: `storage_kind` is `external`, and `path`, `sha256` and `size_bytes` are null. A manifest that has any is `version` 2. Without any it is still `version` 1, so older CLIs can read it, and Files without a `storage_kind` are uploaded ones. In a record's `files`, a citation of an external File has its `id` and `source_url` instead of a path and hash.

Import previews its changes. With `--apply`, up to 100 record and sprint changes commit in one batch.

- **Edits.** Existing records must match their stored revision. Edit the title, status, tags, aliases, fields or body, leaving the generated footer and other metadata intact. In a sprint file, edit the name, slug, goal, dates or position. Use the usual memory commands to change links, parents, hubs, sprint status or archive status. A stale or unknown ID requires a fresh export and review. Removing a file does not delete a record.
- **Task statuses.** A task takes the statuses of the project it is in, including ones you add to that project's `fields.statuses` in the same import. To swap a status that tasks still use for a new one, import twice: add the new status and move the tasks, then remove the old one.
- **Files never change.** Content that does not match its `sha256` stops the import before anything is written. A File the workspace has, by hash, is used as it is: import only sets its archive state to the vault's, and restores content that is missing or damaged. Any other File in the manifest is added, with a new ID and date. Files in the folder that are not in the manifest are ignored and listed as a note; add them with the `memory_write` tool's `add_file`.
- **External Files.** The workspace's File with the same address is used, whatever its id. One with only a location is matched by id, then by the same filename, provider, location and external id. Any other is added.
- **Citations.** Import adds citations that a record's `files` lists and the workspace does not have, and never removes one. A source's `fields.file_id` is pointed at the File with the same content or address in this workspace. An archived record or File cannot get a new citation; that is a note.
- **Order.** Files are added first, then the records in one batch, then citations, then Files are archived. If a later step fails, the earlier ones stay. Export again before you retry, so that new records are not created twice.

For a new page, create a Markdown file in `knowledge/` with front matter like this. Put a new task, note or decision in the folder of an existing project to assign it to that project.

```markdown
---
type: note
title: Example note
tags: [example]
files:
  - path: files/report.pdf
    reason: p. 12
---

This is the note body.
```

A file without an ID creates a new record on each apply. After applying new files, export to a fresh directory to get their IDs before the next import. Import skips symlinks and limits each Markdown file to 1 MiB. Keep the vault directory stable while the CLI runs.

This workflow edits the originating local database. It does not restore records, their IDs or their links into another database. Files are the exception: a vault with only its `files/` folder imports into any workspace.

**Older vaults.** Before the three folders, export wrote records at the root and in `project-<id>/` folders. Import still reads those as it did, also next to the new folders. They do not list a record's own aliases or citations, so an import from one leaves both alone, and a new file at the root still becomes a new record.

### Tools

```sh
unisoul tools search broken links                         # or no words, to list every tool
unisoul tools inspect seo_page_audit                      # input, price, limits and an example
unisoul tools run seo_page_audit --url https://www.example.com
unisoul tools run link_health_check --input '{"url":"https://www.example.com","max_links":10}'
unisoul tools usage                                       # hosted runs counted against your key
```

The free SEO and answer engine tools run on your machine and need no account. Set `UNISOUL_API_KEY` to use the hosted Unisoul API instead, and add `--local` to stay on your machine anyway. Every result starts with its mode, and `--json` has it as `mode`: `local` or `hosted`. Without a key, or with `--local`, running a hosted tool exits 1 and says it needs a Unisoul API key. `usage` always needs a key.

`search` also takes `--category` and `--limit`. `--api-url` or `UNISOUL_API_URL` changes the API origin (the flag wins; the default is `https://api.unisoul.ai`). The hosted API is not live yet.

The [`unisoul-tools` skill](../tools/skills/unisoul-tools/SKILL.md) teaches an Agent to use these tools and read their reports.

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

Exit codes: `0` success, `1` failure (validation errors, revoked version, source-fetch-only skill, memory errors such as `revision_conflict`, handoff errors such as `task_closed`, tools errors such as `api_key_required`), `2` usage error.

From a checkout: `pnpm --filter @unisoul-ai/cli build && node packages/cli/dist/bin.js --help`.
