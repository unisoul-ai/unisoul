# @unisoul-ai/mcp-local

A local MCP server over stdio, so an Agent (Claude Code, Cursor, OpenClaw, Hermes) can use local personas without a Unisoul account. It sits on `PersonaLibrary` and `KnowledgeService` from [`@unisoul-ai/engine`](../engine) and reads the public directory through [`@unisoul-ai/directory-client`](../directory-client). Most people run it through [`@unisoul-ai/cli`](../cli) as `unisoul mcp`; install this package directly only to embed the server in your own program.

By default everything lives under the library root: personas as plain files, and shared memory and Agent Handoff in one local SQLite file each (`memory.db` with the content of Files in `memory-files/`, `handoff.db`, with handoff tokens in `handoff-secrets/`). No sign-in, no hosted Connect. The local server does not install or connect apps: a persona can name the apps it uses, and connecting them is part of hosted Unisoul.

## Install

```sh
npm install @unisoul-ai/mcp-local
```

Node.js 22.16 or later. ESM only. Licensed under Apache-2.0.

## Start it

```sh
npx -y @unisoul-ai/cli mcp                      # published CLI
# or, from a checkout:
pnpm --filter @unisoul-ai/cli... build
node packages/cli/dist/bin.js mcp            # same as `unisoul mcp`
```

The server speaks MCP on stdin and stdout and writes diagnostics to stderr.

## Settings

| Variable                       | Meaning                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `UNISOUL_HOME`                 | Library root. Defaults to `~/.unisoul`. A leading `~` is expanded.                                     |
| `UNISOUL_DIRECTORY_URL`        | Origin of a live directory. Defaults to `https://api.unisoul.ai`.                                      |
| `UNISOUL_DIRECTORY_FIXTURES=1` | Answer directory tools from the bundled contract fixtures. Offline. Wins over the URL.                 |
| `UNISOUL_MEMORY_DB`            | Memory database file. Defaults to `memory.db` in the library root.                                     |
| `UNISOUL_MEMORY_WEB_URL`       | Web origin memory records and sprints link to (`url`). Unset: no links.                                |
| `UNISOUL_HANDOFF_DB`           | Handoff database file. Defaults to `handoff.db` in the library root.                                   |
| `UNISOUL_API_KEY`              | Use the hosted Tools API for `tools_search`, `tools_inspect` and `tools_run`. Unset: free local tools. |
| `UNISOUL_API_URL`              | Origin of the hosted Tools API. Defaults to `https://api.unisoul.ai`.                                  |
| `UNISOUL_AGENT_ID`             | This server's Agent name for handoff grants. Defaults to the host's `clientInfo.name`.                 |

With neither directory setting, the four directory tools use the hosted directory. They only call the network when an Agent uses them. Local persona and knowledge tools always work, offline. An embedder that passes `config.directory = { mode: 'none' }` to `createLocalMcpServer` gets `directory_not_configured` instead.

`unisoul mcp` also takes `--home <dir>`, `--fixtures`, `--base-url <url>` and `--api-url <url>`.

Personas live at `<UNISOUL_HOME>/workspaces/local/personas/<slug>/`. To try the Andi fixture:

```sh
mkdir -p ~/.unisoul/workspaces/local/personas
cp -r packages/persona-spec/fixtures/andi-seo-aeo-cmo ~/.unisoul/workspaces/local/personas/
```

## Claude Code

Add it from a terminal (replace the path with your checkout):

```sh
claude mcp add unisoul --env UNISOUL_DIRECTORY_FIXTURES=1 -- node /path/to/unisoul/packages/cli/dist/bin.js mcp
```

Or put this in `.mcp.json` at the project root:

```json
{
  "mcpServers": {
    "unisoul": {
      "command": "node",
      "args": ["/path/to/unisoul/packages/cli/dist/bin.js", "mcp"],
      "env": {
        "UNISOUL_HOME": "~/.unisoul",
        "UNISOUL_DIRECTORY_FIXTURES": "1"
      }
    }
  }
}
```

## Cursor

Put this in `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project:

```json
{
  "mcpServers": {
    "unisoul": {
      "command": "node",
      "args": ["/path/to/unisoul/packages/cli/dist/bin.js", "mcp"],
      "env": {
        "UNISOUL_HOME": "~/.unisoul",
        "UNISOUL_DIRECTORY_FIXTURES": "1"
      }
    }
  }
}
```

Leave out `UNISOUL_DIRECTORY_FIXTURES` to use the hosted directory. With the published CLI, use `"command": "npx"` and `"args": ["-y", "@unisoul-ai/cli", "mcp"]` instead of the checkout path.

## Tools

| Tool                      | What it does                                                                                                                                                                                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_personas`           | List the personas in the local library. With `query`, find one from what the person remembers.                                                                                                                                                             |
| `get_persona`             | Read one persona: `SOUL.md` in full, the knowledge index, and an adoption receipt. With `skill`, read one pinned skill's files.                                                                                                                            |
| `validate_persona`        | Check a persona without changing it.                                                                                                                                                                                                                       |
| `create_persona`          | Create a persona. Knowledge entries pass the sensitive-content checks.                                                                                                                                                                                     |
| `update_persona`          | Change fields. `skills` and `apps` replace the whole list.                                                                                                                                                                                                 |
| `knowledge_search`        | Search knowledge. Returns summaries. With no query or filter, also returns the index.                                                                                                                                                                      |
| `knowledge_get`           | Read one entry in full.                                                                                                                                                                                                                                    |
| `knowledge_write`         | `create`, `refine` or `record_evidence`, all through `KnowledgeService`.                                                                                                                                                                                   |
| `directory_list_personas` | List public personas.                                                                                                                                                                                                                                      |
| `directory_fetch_persona` | Save a public persona into the local library. Revoked versions are refused.                                                                                                                                                                                |
| `directory_list_skills`   | List public skills with licence and scan status.                                                                                                                                                                                                           |
| `directory_pin_skill`     | Download, verify and pin one skill revision. Revoked and source-fetch-only skills are refused.                                                                                                                                                             |
| `memory`                  | Read shared memory: `search`, `get`, `history`, `sprints`, `sprint`, `board`, `assignees`, `hubs`, `hub_index`, `backlinks`, `neighbours`, `graph`, `path`, `lint`, and the Files reads `files`, `file`, `file_content`, `file_citations`, `record_files`. |
| `memory_write`            | Write shared memory: create, update, archive and link records, plan and merge sprints, add and remove Knowledge Hubs, add, link, cite and archive Files, and `batch` writes.                                                                               |
| `sprint_view`             | Show a sprint as a board. Read-only. Hosts with MCP Apps show the board; every host gets a text summary.                                                                                                                                                   |
| `dispatch_task`           | Hand one task to a handoff target this Agent is granted (for example a Claude Code routine). Never retried.                                                                                                                                                |
| `get_dispatch_task`       | Check a task this Agent handed off: status, deadline and result.                                                                                                                                                                                           |
| `read_task`               | The runner reads the task it was woken to do.                                                                                                                                                                                                              |
| `report_result`           | The runner reports once: `succeeded` or `failed`, a summary and an optional PR link.                                                                                                                                                                       |
| `tools_search`            | Find a tool, such as an SEO or answer engine audit. Never needs a key.                                                                                                                                                                                     |
| `tools_inspect`           | Read one tool: input and output schemas, price, limits and an example. Never needs a key.                                                                                                                                                                  |
| `tools_run`               | Run one tool. Free tools run on this machine; hosted tools need `UNISOUL_API_KEY`.                                                                                                                                                                         |

Every name comes from one table, [`src/tool-names.ts`](src/tool-names.ts). Public tool naming is still open; the current proposal is the prefix `unisoul_`. Hosted `aa__*` tools are a separate catalogue.

### Reading Files

`memory` with `action=file_content` returns text as text, and a PNG, JPEG, WebP, GIF or AVIF image of up to 5 MiB as an MCP `image` block after the JSON. For video, audio, PDF, larger images and other types it returns `local_path` and `file_uri`: where the bytes are in the `memory-files` folder. That file is named by its hash, without an extension, and is for reading only; changing it damages the File. Archived Files give neither an image nor a path.

### Finding a persona

`list_personas` with a `query` ranks personas by plain word matching across names, descriptions, missions, skill names, knowledge titles and sources. A word the person wrote as a name ("Postiz") counts double. No model is involved, so the same query gives the same answer.

```json
{
  "query": "the persona based on Postiz's go-to-market",
  "terms": ["postiz", "go", "market"],
  "confidence": "strong",
  "matches": [
    {
      "slug": "relay",
      "name": "Relay · Trend-Led Distribution Desk",
      "library": "local",
      "matched_terms": ["postiz"],
      "missed_terms": ["go", "market"],
      "matched_because": "skill \"postiz-shorts-playbook\""
    }
  ],
  "next": { "tool": "get_persona", "arguments": { "persona": "relay" } }
}
```

`confidence` is `strong` when one persona clearly leads, `weak` when the Agent should check with the person, and `none` when nothing matched.

### Adoption receipt

`get_persona` labels what it returned so an Agent does not claim more than it loaded:

```json
{
  "summary": "Soul: returned in full. Knowledge: 4 entries indexed, none loaded. Skills: 1 pinned, 1 referenced only; no skill files loaded. Apps: none.",
  "soul": { "delivery": "full", "file": "SOUL.md" },
  "knowledge": {
    "delivery": "index_only",
    "entries": 4,
    "loaded_entries": 0,
    "next": [
      {
        "tool": "knowledge_search",
        "arguments": { "persona": "andi-seo-aeo-cmo", "query": "<topic>" }
      }
    ]
  },
  "skills": {
    "pinned": 1,
    "referenced": 1,
    "items": [
      {
        "slug": "release-notes-writer",
        "state": "pinned",
        "loaded": false,
        "next": {
          "tool": "get_persona",
          "arguments": { "persona": "andi-seo-aeo-cmo", "skill": "release-notes-writer" }
        }
      },
      {
        "slug": "launch-plan",
        "state": "referenced",
        "loaded": false,
        "next": {
          "tool": "directory_pin_skill",
          "arguments": { "persona": "andi-seo-aeo-cmo", "skill": "launch-plan" }
        }
      }
    ]
  }
}
```

### Shared memory

`memory` and `memory_write` come from [`@unisoul-ai/memory`](../memory). They keep projects, tasks, notes and decisions in one SQLite file that every Agent on the machine shares, so one Agent can pick up where another stopped. Writes are recorded as the host named in `initialize` (for example `Claude Code`). Updates need the revision the Agent last read, so a stale write fails with `revision_conflict` and the current record instead of overwriting another Agent's change. The `unisoul memory` CLI commands read and write the same file.

### Files

Files are raw sources (a report, an export, an interview) that Knowledge cites. An Agent saves one with `memory_write` and `action=add_file`, sending the text or base64 itself: the server never opens a path or URL it is given. For a file hosted elsewhere (Google Drive, Figma, a local path) `action=link_file` records the link or location and who hosts it, without its content, so any Agent can find it later. It cites the File from a record with `cite_file`, or names it in a source's `fields.file_id`. A File cannot be edited, only archived. Its content is kept in the `memory-files` folder next to `memory.db` (up to 25 MiB each), so back up both.

### Knowledge Hubs

A Knowledge Hub is a record (normally a note) added as an entry point to what the workspace knows: who the company is, what it sells, how it talks. There can be several. Add one with `memory_write` and `action=add_company_hub` (`id`, and optionally `slug` and `display_order`), remove it with `remove_company_hub`, and list them with `memory` and `action=hubs`, which also returns the active projects and current sprints. Link a hub to projects, personas and docs with `related_to` links.

The resource `unisoul://workspace/context` (`text/markdown`) is the workspace on one page: how to use it, each hub with a summary and its linked records, active projects and current sprints, and what to write back. With exactly one hub it includes the hub's text. With none it says how to add one. It is at most 6 KB, so long hub text is cut and followed by the call that reads the rest. `resources/list` lists it and `resources/read` returns it. The server instructions open with these rules: read Knowledge first, keep Projects up to date, and write back decisions and lasting findings. To put the same rules in a repository's `AGENTS.md`, run [`unisoul schema`](../cli/README.md#agent-rules-for-a-repository).

### Sprint board

`sprint_view` shows a sprint as a board: its tasks in columns by status: the default six, or the project's own statuses. It reads the same board as `memory` with `action=board` and writes nothing.

| Argument     | What it picks                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------- |
| `sprint`     | `active` (the default), `next`, or a sprint slug.                                              |
| `sprint_id`  | A sprint by id. Pass this or `sprint`, not both.                                               |
| `project_id` | A project id or ref. The board lists only that project's tasks. Counts cover the whole sprint. |

The result has two parts:

- `structuredContent`: the board as a `SprintView` v1 (the contract is in [`@unisoul-ai/views`](../views#sprintview-v1)).
- `content`: a short text summary, for hosts that do not show the board:

```text
Sprint: MVP (Current, 2026-12-14 to 2026-12-28)
Goal: A board people can read
3 tasks: Not started 1, In progress 1, Waiting 0, On hold 0, Done 1, Archived 0
```

When there is nothing to show, the result is not an error. The summary says why (`There is no active sprint.`, `This sprint has no tasks yet.` or that the sprint was not found) and the `SprintView` carries the same reason in `emptyReason`. A project that does not exist, and memory that cannot be opened, are tool errors as for `memory`.

A board carries at most 500 tasks. When a sprint has more, `truncated` is true and the summary says how many are listed.

#### The board in MCP Apps hosts

The server supports [MCP Apps](https://github.com/modelcontextprotocol/ext-apps). A host that does too shows the board in the conversation:

- `initialize` advertises `resources` and the `io.modelcontextprotocol/ui` extension, next to `tools`.
- `sprint_view` names its View in `_meta.ui.resourceUri` (and the older `_meta["ui/resourceUri"]`).
- `resources/list` lists the View, and `resources/read` for `ui://unisoul/sprint-board-v1.html` returns it: one self-contained HTML file with the MIME type `text/html;profile=mcp-app`. It holds no board data and loads nothing from the network. Any URI other than the View and `unisoul://workspace/context` is the error `-32002` (Resource not found).

The View renders the tool's `structuredContent`. Its Refresh button calls `sprint_view` again with the same arguments. Hosts that do not know MCP Apps ignore all of this and use the text summary.

Which hosts show the board, and the automated host test that checks this server against the View, are in [docs/mcp-apps-compatibility.md](../../docs/mcp-apps-compatibility.md).

The View and the `SprintView` mapper come from `@unisoul-ai/views`, which is not on npm yet. The build inlines them into `dist/views.js`, so this package does not depend on it.

### Agent Handoff

`dispatch_task`, `get_dispatch_task`, `read_task` and `report_result` come from [`@unisoul-ai/handoff`](../handoff). Tasks live in `handoff.db` in the library root; routine tokens and webhook secrets live owner-only in `handoff-secrets/` and are never returned by a tool. The calling Agent is named by `UNISOUL_AGENT_ID`, else the host's `clientInfo.name` (for example `claude-code`): grants and the runner check use that name. Local names are self-asserted by the host, so treat grants as a guardrail between your own Agents, not a security boundary. Targets, grants and result webhooks are set up with `unisoul handoff` (Agents cannot add them). While a handoff tool has been used, the server also times out overdue tasks and sends result webhooks every 15 seconds.

### Tools

`tools_search`, `tools_inspect` and `tools_run` are three fixed tools over the catalog in [`@unisoul-ai/tools`](../tools), so the catalog can grow without changing this server's tool list. An Agent searches, inspects the match, then runs it with `{ "tool_id": "seo_page_audit", "input": { "url": "https://www.example.com" } }`.

Without `UNISOUL_API_KEY` they use the free SEO and answer engine tools, which run on this machine and fetch the public page the Agent names. With a key they use the hosted Unisoul API (not live yet), unless the call passes `local: true`. Every successful result has `mode`: `local` or `hosted`. Running a hosted tool without a key fails with `api_key_required`.

The [`unisoul-tools` skill](../tools/skills/unisoul-tools/SKILL.md) teaches an Agent these steps, how to read the scores and how to cite a result.

### Errors

A tool that fails returns `isError: true` and `{ "error": { "code", "message", "details" } }`. Common codes: `persona_not_found`, `invalid_arguments`, `knowledge_sensitive_blocked`, `knowledge_needs_review`, `directory_not_configured`, `revoked`, `source_fetch_required`, the memory codes such as `revision_conflict`, `not_found` and `secret_detected`, and the handoff codes `task_not_found`, `task_closed` and `invalid_params`, and the tools codes `api_key_required`, `tool_not_found`, `invalid_input`, `unauthorized`, `forbidden` and `rate_limited`.

Knowledge writes that hold secrets, credentials or personal data are refused. Writes that look like client names or private figures are refused until rewritten in general terms. Agent-written entries are always private and are stored outside the persona folder, so they are never exported with it.

## Use as a library

```ts
import { createLocalMcpServer, serveStreams } from '@unisoul-ai/mcp-local';

const server = createLocalMcpServer({ env: process.env });
await serveStreams(server, process.stdin, process.stdout);
```

No dependency on any app, or on `config`, `db`, `auth` or `crypto`. JSON-RPC types and helpers live in `src/jsonrpc.ts` (no dependency on the hosted Gateway's `mcp-core`); there is no MCP SDK dependency.
