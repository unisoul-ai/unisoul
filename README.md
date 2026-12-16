# Unisoul

[![npm version](https://img.shields.io/npm/v/%40unisoul-ai/cli)](https://www.npmjs.com/package/@unisoul-ai/cli)
[![Licence: Apache-2.0](https://img.shields.io/github/license/unisoul-ai/unisoul)](LICENSE)
[![CI](https://github.com/unisoul-ai/unisoul/actions/workflows/ci.yml/badge.svg)](https://github.com/unisoul-ai/unisoul/actions/workflows/ci.yml)
[![GitHub stars](https://img.shields.io/github/stars/unisoul-ai/unisoul?style=flat)](https://github.com/unisoul-ai/unisoul/stargazers)

Open-source building blocks for the Unisoul Persona engine. A Persona is a plain folder of files (`SOUL.md`, pinned skills, declared apps and optional knowledge) that any Agent can load. These packages let you create, validate and serve Personas locally, with no Unisoul account, and read the public Unisoul directory when you want to.

## Try it

```sh
npx -y @unisoul-ai/cli --help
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

## Packages

| Package                                                     | What it is                                                           |
| ----------------------------------------------------------- | -------------------------------------------------------------------- |
| [`@unisoul-ai/persona-spec`](packages/persona-spec)         | The portable Persona format: schema, parser, validator and fixtures. |
| [`@unisoul-ai/skills-core`](packages/skills-core)           | Skill parsing, bundling and verification.                            |
| [`@unisoul-ai/knowledge`](packages/knowledge)               | Knowledge files for a Persona, with secret detection.                |
| [`@unisoul-ai/directory-client`](packages/directory-client) | Read-only client for the public Unisoul directory API.               |
| [`@unisoul-ai/engine`](packages/engine)                     | Create, read, update, validate and pin skills for local Personas.    |
| [`@unisoul-ai/memory`](packages/memory)                     | Shared Agent memory: projects, tasks, notes and decisions.           |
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

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, the repo layout and how to propose changes.

## Licence

Apache-2.0. Copyright 2026 Unisoul. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
