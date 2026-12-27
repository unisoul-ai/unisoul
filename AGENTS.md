# Unisoul — agent guide

Read this before changing the repository. Contribution basics (setup, checks, pull requests) are in [CONTRIBUTING.md](CONTRIBUTING.md).

## What this is

Unisoul's open-source packages (Apache-2.0): the Persona format and engine, shared Agent memory, and Agent Handoff, plus a local stdio MCP server (`unisoul mcp`) and the `unisoul` CLI. They run on a person's own machine with a local SQLite database and no account.

- `packages/persona-spec`, `skills-core`, `knowledge`: portable Persona, skill and knowledge primitives.
- `packages/engine`, `directory-client`: local Persona engine and read-only public directory client.
- `packages/memory`: `@unisoul-ai/memory`, shared Agent memory.
- `packages/handoff`, `handoff-protocol`: `@unisoul-ai/handoff*`, Agent Handoff and its webhook protocol.
- `packages/mcp-local`, `cli`: local MCP server and CLI.
- `packages/views`: `@unisoul-ai/views`, generic MCP Apps views over the memory contract (private for now, not on npm).
- `packages/tools`: `@unisoul-ai/tools`, the Core Tools catalog, SSRF-safe fetcher and free SEO and AEO tools (private for now, not on npm).

Requires Node >= 22.16 (the SQLite store uses FTS5).

## Open-source split

This repo is public. The hosted Unisoul service is built in a separate private repo and keeps auth, Connect, billing, infra and its hosted stores private. The three pillars — personas, Agent Handoff, and memory and projects — are open here.

**This repo is the one codebase for the memory and Handoff engines.** Improvements land here first; the hosted service pulls them in from npm instead of keeping its own copy. Hosted-only concerns (its database backend, auth, tenancy and policy hooks) live in the private repo and plug in through the public interfaces, so they never need to be added here. The plan is in [ROADMAP.md](ROADMAP.md).

Rules:

1. **Change the engine here.** Changes to memory or Handoff behaviour, fields, MCP tool actions, or the `MemoryStore` / `HandoffStore` interfaces belong in this repo. If a hosted need can't be expressed yet, add a generic, optional extension point (an interface, backend or hook) rather than hosted-specific behaviour.
2. **Keep private material out.** Never add hosted-service code, secrets, credentials, internal hostnames, cloud resource names or OAuth client ids to this repo. When porting behaviour from the hosted service, reimplement only the public contract.
3. **Mirroring is a temporary bridge.** The hosted service is still moving onto these packages. Until it does, a change to memory or Handoff behaviour, fields, tool actions or store interfaces should note in its PR description that the hosted service needs the same change, so maintainers can carry it across with the same field names. This step goes away as the hosted service consumes the published packages. Keep logic generic and storage-agnostic so that can happen.
4. **No web app here, but generic views are.** This repo has no web app. Generic MCP Apps views (a view's data contract, its mapper, and later its component and View bundle) live in `packages/views`, because they hold no hosted logic or secrets and sit on the public memory contract ([ADR 0001](docs/decisions/0001-generic-mcp-apps-views.md)). UI work on the hosted service still does not need changes here unless it changes a memory, Handoff or views contract.
5. **Copy.** Say the Handoff protocol and local runtime are open source, not the hosted service.
