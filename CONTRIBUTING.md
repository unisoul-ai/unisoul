# Contributing to Unisoul

Thanks for helping out. Bug reports, ideas and pull requests are all welcome.

Not sure where to start? [ROADMAP.md](ROADMAP.md) says where the project is heading and which pieces suit a first pull request.

## Development setup

You need Node 22.16.0 (see [`.node-version`](.node-version); 22.16 or newer works) and pnpm 10.33 or newer. With [corepack](https://nodejs.org/api/corepack.html) enabled, `corepack enable` picks up the pinned pnpm version automatically.

```sh
git clone https://github.com/unisoul-ai/unisoul.git
cd unisoul
pnpm install
pnpm build
pnpm test
```

Useful commands, all run from the repo root:

| Command             | What it does                              |
| ------------------- | ----------------------------------------- |
| `pnpm install`      | Install dependencies for every package.   |
| `pnpm build`        | Build all packages (`tsc`).               |
| `pnpm typecheck`    | Type-check all packages without emitting. |
| `pnpm lint`         | Run ESLint on every package.              |
| `pnpm test`         | Run the Vitest suites in every package.   |
| `pnpm format`       | Format the repo with Prettier.            |
| `pnpm format:check` | Check formatting without changing files.  |
| `pnpm clean`        | Remove build output.                      |

Build before you test or run the CLI from source, because packages import each other's built output. To try the CLI from your checkout:

```sh
node packages/cli/dist/bin.js --help
```

## Repository layout

| Path                        | Contents                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `packages/persona-spec`     | The portable Persona format: [`SPEC.md`](packages/persona-spec/SPEC.md), JSON Schemas, parsers, validators and fixtures.            |
| `packages/skills-core`      | Skill parsing, bundling and verification.                                                                                           |
| `packages/knowledge`        | Knowledge files for a Persona, with secret detection.                                                                               |
| `packages/directory-client` | Read-only client for the public Unisoul directory API (`https://api.unisoul.ai/public/v1`).                                         |
| `packages/engine`           | Create, read, update, validate and pin skills for local Personas.                                                                   |
| `packages/memory`           | Shared Agent memory: records, revisions, links, sprints, search, a SQLite store and the memory tools.                               |
| `packages/handoff`          | Agent Handoff: targets, grants, the task lifecycle, providers, a SQLite store, the local runner and the handoff tools.              |
| `packages/handoff-protocol` | The handoff webhook protocol: events, headers and HMAC-SHA256 sign and verify. No dependencies.                                     |
| `packages/mcp-local`        | A local stdio MCP server over the engine.                                                                                           |
| `packages/cli`              | The `unisoul` command line.                                                                                                         |
| `packages/views`            | Generic MCP Apps views: the sprint board, shared tokens and primitives, host adapters and View bundle. Private for now, not on npm. |
| `packages/tools`            | Core Tools: the tool catalog, an SSRF-safe fetcher and the free SEO and AEO tools. Private for now, not on npm.                     |
| `docs/api`                  | OpenAPI description of the public directory API.                                                                                    |
| `docs/decisions`            | Architecture decision records.                                                                                                      |

## Proposing a Persona spec change

The Persona spec is shared by every tool that reads Personas, so changes need discussion before code:

1. **Open an issue first** describing the change, why it's needed, and which files or fields it affects.
2. Wait for a maintainer to agree on the direction.
3. In your PR, update [`SPEC.md`](packages/persona-spec/SPEC.md), the JSON Schema in `packages/persona-spec/schema/`, the parser or validator, fixtures and tests together, and note whether the change is backwards compatible.

Small fixes that don't change the spec's behaviour (typos, clarifications, tests) can go straight to a PR.

## Pull requests

1. Fork the repo and create a branch from `main`.
2. Keep the change focused, and add or update tests for it.
   If it changes what a package does, add a line under `## Unreleased` in that package's `CHANGELOG.md`.
3. Before opening the PR, check that these pass:
   - `pnpm build`
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test`
   - `pnpm exec prettier --check <files you changed>`
4. Fill in the PR template and link any related issue.

CI runs install, build, typecheck, lint and test on every pull request.

## Licence

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE), the same licence as the project.

## Security issues

Please don't report security vulnerabilities in public issues or pull requests. Report them privately by opening a security advisory from the repo's [Security tab](https://github.com/unisoul-ai/unisoul/security/advisories/new) ("Report a vulnerability").
