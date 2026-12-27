# Unisoul

[![npm version](https://img.shields.io/npm/v/%40unisoul-ai/cli)](https://www.npmjs.com/package/@unisoul-ai/cli)
[![Licence: Apache-2.0](https://img.shields.io/github/license/unisoul-ai/unisoul)](LICENSE)
[![CI](https://github.com/unisoul-ai/unisoul/actions/workflows/ci.yml/badge.svg)](https://github.com/unisoul-ai/unisoul/actions/workflows/ci.yml)
[![GitHub stars](https://img.shields.io/github/stars/unisoul-ai/unisoul?style=flat)](https://github.com/unisoul-ai/unisoul/stargazers)

**Give your Agents a soul, a shared memory and a way to hand work to each other.**

Unisoul's open-source engine is for Agents that work as a team. It runs on your own machine, plugs into Claude Code, Cursor and any other MCP client, and needs no account.

Today it gives your Agents Personas, shared memory and Agent Handoff. Next, shared memory is set to grow into a knowledge graph for Agents and the people they work with: Markdown pages, `[[wikilinks]]` and backlinks, safe for many writers at once. See the [roadmap](ROADMAP.md).

```sh
npm install -g @unisoul-ai/cli
claude mcp add --scope user unisoul -- unisoul mcp
```

## The problem

Coding Agents are brilliant for one session. Then the session ends.

- **They forget.** Tomorrow's session starts from zero. The decision you made on Tuesday, the task that was half done, the reason you picked one library over another: gone, unless you paste it back in.
- **They can't share.** Claude Code in one terminal and Cursor in another never see each other's notes. Two Agents on one project work as strangers.
- **They can't hand off.** When one Agent should pass a job to another, such as a nightly routine or a runner on another box, there's no standard way to send it and no proof of what came back.
- **They drift.** Every tool has its own instructions file, so "how this Agent should behave" gets copied, edited and lost.

## What Unisoul gives you

### Personas: one Agent identity for every tool

A Persona is a plain folder: a `SOUL.md` with the mission and way of working, plus pinned skills, the apps it uses and optional knowledge. Write it once and any Agent connected to Unisoul can load it. Check it with `unisoul validate`, keep it in git, share it.

```sh
unisoul init ~/.unisoul/workspaces/local/personas/code-reviewer \
  --name "Code Reviewer" --mission "Review every PR for correctness first, style second." \
  --soul "Be direct. Cite file and line."
```

Then ask your Agent: _"Load the Code Reviewer persona and review this branch."_ Your Agent can also create and update Personas for you.

### Shared memory: projects, tasks, notes and decisions every Agent can see

One local file that every connected Agent reads and writes. Every change is a revision that records who made it and why. No record is ever deleted, and an Agent working from a stale read can't overwrite another Agent's change. You can read and correct everything your Agents wrote from the terminal.

```sh
unisoul memory add project "Website relaunch"     # gets the key WR
unisoul memory add task "Write the launch post" --project WR --priority high
unisoul memory search launch                       # lists the task with its ref, like WR-2
unisoul memory show WR-2 --history
```

Your Agents see the same records through the `memory` and `memory_write` tools: _"What's left on the website relaunch?"_

### Agent Handoff: hand a job to another Agent and get a signed result back

Tell Unisoul which Agents can take work (a Claude Code routine, or any runner behind a webhook) and who may send it to them. One Agent dispatches a task, the other reads it and reports once, and the result arrives at your webhook signed with HMAC-SHA256, so your receiver can check it's genuine. A task that may already have reached the runner is never fired twice.

```sh
unisoul handoff targets add --agent local-runner --provider webhook \
  --fire-url http://localhost:8788/wake    # prints the target id and its signing secret
unisoul handoff grants add <target-id> claude-code
unisoul handoff webhook set claude-code http://localhost:8787/results   # where results go
```

With your runner listening on that URL, ask Claude Code: _"Hand the flaky-test fix to the local runner."_ The full walkthrough, with a local runner, a Claude Code routine and a result receiver, is in [docs/handoff-walkthrough.md](docs/handoff-walkthrough.md).

## Quickstart

You need [Node.js](https://nodejs.org) 22.16 or newer. Unisoul uses the built-in `node:sqlite`, so there's nothing else to install.

**1. Install the CLI**

```sh
npm install -g @unisoul-ai/cli
unisoul --version
```

Or run any command without installing: `npx -y @unisoul-ai/cli --help`.

**2. Write something to memory**

```sh
unisoul memory add project "Mobile app"
unisoul memory add decision "Ship the beta on Friday" --project MA --body "Agreed with the team."
unisoul memory list
```

**3. Connect your Agent** (below), then ask it: _"Search Unisoul memory for the mobile app. What did we decide?"_ It answers from the record you just wrote.

Everything lives in `~/.unisoul` (set `UNISOUL_HOME` to move it): Personas as plain folders, memory in `memory.db` and Handoff tasks in `handoff.db`.

## Connect your Agent

`unisoul mcp` is a local MCP server on stdin and stdout, so any MCP client can run it.

**Claude Code**

```sh
claude mcp add --scope user unisoul -- unisoul mcp
```

Without a global install: `claude mcp add --scope user unisoul -- npx -y @unisoul-ai/cli mcp`.

**Cursor**: put this in `~/.cursor/mcp.json` (every project) or `.cursor/mcp.json` (one project).

```json
{
  "mcpServers": {
    "unisoul": {
      "command": "npx",
      "args": ["-y", "@unisoul-ai/cli", "mcp"]
    }
  }
}
```

**Other clients**: run `unisoul mcp` (or `npx -y @unisoul-ai/cli mcp`) as a stdio server. Settings such as `UNISOUL_HOME` and `UNISOUL_AGENT_ID` are in the [`@unisoul-ai/mcp-local` README](packages/mcp-local/README.md#settings).

Once connected, your Agent has these tools:

| Area      | Tools                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Personas  | `list_personas`, `get_persona`, `create_persona`, `update_persona`, `validate_persona`                                                           |
| Knowledge | `knowledge_search`, `knowledge_get`, `knowledge_write`                                                                                           |
| Memory    | `memory` (search, history, sprints, boards and more), `memory_write` (create, update, archive, link, batch), `sprint_view` (a sprint as a board) |
| Handoff   | `dispatch_task`, `get_dispatch_task` (sender); `read_task`, `report_result` (runner)                                                             |
| Directory | `directory_list_personas`, `directory_fetch_persona`, `directory_list_skills`, `directory_pin_skill`                                             |
| Tools     | `tools_search`, `tools_inspect`, `tools_run` (free SEO and answer engine audits on your machine; hosted tools need a Unisoul API key)            |

## How it works

```text
  Claude Code     Cursor     any MCP client        you, with the unisoul CLI
        \           |          /                             |
         +---- unisoul mcp ---+                              |
                    |                                        |
                    +------------- ~/.unisoul ---------------+

  ~/.unisoul/
    workspaces/local/personas/   plain folders: SOUL.md, skills, knowledge
    memory.db                    projects, tasks, notes, decisions, history
    handoff.db                   targets, grants, tasks, results
    handoff-secrets/             tokens and signing secrets, owner-only
```

- **Local first.** Everything is on your disk. Unisoul only goes online when you ask it to: the directory tools call the public directory, `tools_run` fetches the page you name, the tools commands use the hosted Unisoul API if you set `UNISOUL_API_KEY`, and Handoff calls the targets and webhooks you set up.
- **Safe with several writers.** The MCP server and the CLI can write at the same time. Writes take SQLite's lock, and every update names the revision it read, so a stale write fails with `revision_conflict` instead of overwriting.
- **Every change has an author.** Writes are recorded as the Agent that made them (the MCP client's name, for example `claude-code`; CLI writes show as `unisoul CLI`), so history shows who changed what.
- **Secrets stay out.** Memory and knowledge refuse writes that look like credentials, and Handoff tokens are never returned by a tool.

## Packages

All packages are Apache-2.0 and released together at one version.

| Package                                                     | What it is                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------- |
| [`@unisoul-ai/cli`](packages/cli)                           | The `unisoul` command line. Start here.                              |
| [`@unisoul-ai/mcp-local`](packages/mcp-local)               | The local stdio MCP server behind `unisoul mcp`.                     |
| [`@unisoul-ai/persona-spec`](packages/persona-spec)         | The portable Persona format: schema, parser, validator and fixtures. |
| [`@unisoul-ai/engine`](packages/engine)                     | Create, read, update, validate and pin skills for local Personas.    |
| [`@unisoul-ai/skills-core`](packages/skills-core)           | Skill parsing, bundling and verification.                            |
| [`@unisoul-ai/knowledge`](packages/knowledge)               | Knowledge files for a Persona, with secret detection.                |
| [`@unisoul-ai/memory`](packages/memory)                     | Shared Agent memory: projects, tasks, notes and decisions.           |
| [`@unisoul-ai/handoff`](packages/handoff)                   | Agent Handoff: targets, grants, a never-retry task lifecycle.        |
| [`@unisoul-ai/handoff-protocol`](packages/handoff-protocol) | Handoff webhook events and HMAC-SHA256 sign and verify. No deps.     |
| [`@unisoul-ai/directory-client`](packages/directory-client) | Read-only client for the public Unisoul directory API.               |
| [`@unisoul-ai/tools`](packages/tools)                       | Tool catalog, SSRF-safe fetcher and free SEO and AEO audit tools.    |

The memory and Handoff stores sit behind the `MemoryStore` and `HandoffStore` interfaces, so you can embed them in your own program or put other storage behind the same tools.

## Where it's heading

Shared memory is becoming a shared knowledge graph. The plan for 0.3 is wikilinks, new record and link types, and graph reads such as backlinks and neighbours. After that come a Markdown vault export you can open in your favourite note editor, and optional semantic search. The [roadmap](ROADMAP.md) has the detail and the pieces that make good first contributions.

## Open source and hosted Unisoul

Everything in this repo runs locally and free: Personas, shared memory, Agent Handoff, the CLI and the local MCP server, plus a read-only client for the public directory.

[Unisoul](https://www.unisoul.ai) is the hosted service. It shares the same Persona format and the same memory and Handoff contracts. It adds what a local tool can't: connecting your Agents to apps such as GitHub, Notion and Slack, sharing memory with a team across machines, and publishing Personas and skills to the public directory. You don't need it to use anything here.

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the repo layout and how to propose a change. If you're an Agent working in this repo, read [AGENTS.md](AGENTS.md) first.

To build from source you need Node 22.16 or newer and pnpm 10.33.3 or newer:

```sh
git clone https://github.com/unisoul-ai/unisoul.git
cd unisoul
pnpm install
pnpm build
pnpm test
node packages/cli/dist/bin.js --help
```

Packages depend on each other through `workspace:*`, and pnpm swaps in the exact version when it publishes. All packages are released together at one version (0.2.0 and later), so `@unisoul-ai/cli@0.2.0` depends on exactly `0.2.0` of each `@unisoul-ai` package it uses. Maintainers: see [RELEASING.md](RELEASING.md).

## Licence

Apache-2.0. Copyright 2026 Unisoul. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
