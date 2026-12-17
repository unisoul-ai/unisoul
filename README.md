# Unisoul

[![npm version](https://img.shields.io/npm/v/%40unisoul-ai/cli)](https://www.npmjs.com/package/@unisoul-ai/cli)
[![Licence: Apache-2.0](https://img.shields.io/github/license/unisoul-ai/unisoul)](LICENSE)
[![CI](https://github.com/unisoul-ai/unisoul/actions/workflows/ci.yml/badge.svg)](https://github.com/unisoul-ai/unisoul/actions/workflows/ci.yml)
[![GitHub stars](https://img.shields.io/github/stars/unisoul-ai/unisoul?style=flat)](https://github.com/unisoul-ai/unisoul/stargazers)

Open-source building blocks for the Unisoul Persona engine. A Persona is a plain folder of files (`SOUL.md`, pinned skills, declared apps and optional knowledge) that any Agent can load. These packages let you create, validate and serve Personas locally, with no Unisoul account, and read the public Unisoul directory when you want to.

## Try it

You need Node.js 22.16 or newer (the memory and Handoff stores use the built-in `node:sqlite`).

```sh
npx -y @unisoul-ai/cli --help
```

Or install the `unisoul` command once, so the `unisoul memory` and `unisoul handoff` examples below work as written:

```sh
npm install -g @unisoul-ai/cli
```

Run the local MCP server so an Agent (Claude Code, Cursor and others) can use your Personas:

```sh
claude mcp add unisoul -- npx -y @unisoul-ai/cli mcp
```

## Shared memory

Agents forget everything between sessions, and two Agents on the same project never see each other's notes. Unisoul memory fixes that locally: projects, tasks, notes and decisions in one SQLite file (`~/.unisoul/memory.db`) that every Agent connected to `unisoul mcp` reads and writes through the `memory` and `memory_write` tools. Every change is a revision with who made it and why, nothing is deleted, and an Agent working from a stale read cannot overwrite another's change.

```sh
unisoul memory add project "Website relaunch"
unisoul memory list
unisoul memory show <id> --history
```

See [`@unisoul-ai/memory`](packages/memory) for the store API and the tool reference.

## Agent Handoff

One Agent hands a job to another and gets the result back. A **target** is the Agent that does the work and how to wake it: a Claude Code routine (experimental) or any runner behind a signed webhook. A **grant** lets an Agent hand that target tasks. Only the task id is sent; the runner reads the instructions with `read_task` and reports once with `report_result`. If a wake request may have reached the runner (`fire_unknown`), the task is never fired again. Results arrive at your webhook signed with HMAC-SHA256.

Local end to end: Claude Code hands a task to a Claude Code routine, and the result comes back verified.

```sh
# 1. The routine. Create it in Claude Code, copy its fire URL and token.
#    The token is read from the environment and kept owner-only in ~/.unisoul/handoff-secrets/.
export UNISOUL_ROUTINE_TOKEN=...
unisoul handoff targets add --agent nightly-routine --provider claude-routine \
  --fire-url https://api.anthropic.com/v1/claude_code/routines/trig_.../fire

# 2. Let Claude Code (its MCP clientInfo name is claude-code) hand it tasks,
#    and send claude-code's results to a local receiver. The signing secret is printed once.
unisoul handoff grants add <target-id> claude-code
unisoul handoff webhook set claude-code http://localhost:8787/results
```

```js
// receiver.mjs: verify each result with @unisoul-ai/handoff-protocol only.
import { createServer } from 'node:http';
import { verify } from '@unisoul-ai/handoff-protocol';

createServer((req, res) => {
  let rawBody = '';
  req.on('data', (chunk) => (rawBody += chunk));
  req.on('end', async () => {
    const result = await verify({ secret: process.env.SECRET, rawBody, headers: req.headers });
    console.log(result.ok ? result.payload : `rejected: ${result.reason}`);
    res.writeHead(result.ok ? 200 : 400).end();
  });
}).listen(8787);
```

```sh
# 3. In Claude Code (with `unisoul mcp` added), ask: "Hand the flaky-test fix to the nightly routine."
#    Claude Code calls dispatch_task; the routine is fired with {"text": "<task id>"}.
#    Or from the shell: unisoul handoff dispatch <target-id> --as claude-code --instructions "..."

# 4. The routine runs in the cloud and cannot reach your local MCP server, so record its result
#    here (a runner on this machine would call read_task and report_result itself):
unisoul handoff report <task-id> --status succeeded --summary "Fixed the race" \
  --pr-url https://github.com/you/repo/pull/42
# receiver.mjs prints the verified dispatch_task.finished payload.
```

For a runner on your own machine, use `--provider webhook --fire-url http://localhost:<port>/wake`: it receives a signed `dispatch_task.wake` event, verifies it with the same package, and calls `read_task` and `report_result` through `unisoul mcp` with `UNISOUL_AGENT_ID` set to its target's agent name. See [`@unisoul-ai/handoff`](packages/handoff) and [`@unisoul-ai/handoff-protocol`](packages/handoff-protocol).

## Packages

| Package                                                     | What it is                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------- |
| [`@unisoul-ai/persona-spec`](packages/persona-spec)         | The portable Persona format: schema, parser, validator and fixtures. |
| [`@unisoul-ai/skills-core`](packages/skills-core)           | Skill parsing, bundling and verification.                            |
| [`@unisoul-ai/knowledge`](packages/knowledge)               | Knowledge files for a Persona, with secret detection.                |
| [`@unisoul-ai/directory-client`](packages/directory-client) | Read-only client for the public Unisoul directory API.               |
| [`@unisoul-ai/engine`](packages/engine)                     | Create, read, update, validate and pin skills for local Personas.    |
| [`@unisoul-ai/memory`](packages/memory)                     | Shared Agent memory: projects, tasks, notes and decisions.           |
| [`@unisoul-ai/handoff`](packages/handoff)                   | Agent Handoff: targets, grants, a never-retry task lifecycle.        |
| [`@unisoul-ai/handoff-protocol`](packages/handoff-protocol) | Handoff webhook events and HMAC-SHA256 sign and verify. No deps.     |
| [`@unisoul-ai/mcp-local`](packages/mcp-local)               | A local stdio MCP server over the engine.                            |
| [`@unisoul-ai/cli`](packages/cli)                           | The `unisoul` command line.                                          |

## Develop

You need Node 22.16 or newer and pnpm 10.

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```

Packages depend on each other through `workspace:*`; pnpm swaps in the exact version when it publishes.

All packages are released together at one version (0.2.0 and later), so `@unisoul-ai/cli@0.2.0` depends on exactly `0.2.0` of each `@unisoul-ai` package it uses. Maintainers: see [RELEASING.md](RELEASING.md).

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the repo layout and how to propose changes.

## Licence

Apache-2.0. Copyright 2026 Unisoul. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
