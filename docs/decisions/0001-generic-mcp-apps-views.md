# ADR 0001: Generic MCP Apps views live in this repo as `@unisoul-ai/views`

- Status: Accepted
- Date: 2026-12-21

## Context

Unisoul is adding views an Agent's client can show as an MCP App. The first is a read-only sprint board over shared memory.

A view has four generic parts:

1. a data contract (what the view renders, as plain JSON),
2. a mapper from the memory engine's read model to that contract,
3. a component that renders the contract,
4. a View bundle an MCP server can serve.

None of these needs anything from the hosted service. The sprint board reads only what `@unisoul-ai/memory` already returns from `getBoard`, and that package is public. The local MCP server (`unisoul mcp`) should be able to serve the same board from a local SQLite database with no account.

This repo's agent guide used to say "UI is not here". That was about the hosted web app, and it left no place for a generic view.

## Decision

Generic MCP Apps views live in this public repo, in `packages/views` (`@unisoul-ai/views`, Apache-2.0): the contract, the mapper, the board component and the View bundle.

They belong here because they hold no hosted logic and no secrets, and they sit on the public memory contract. Keeping them next to the engine means a change to a memory read model and the view that renders it land in one pull request, and the local runtime and the hosted service render the same thing from the same code.

These stay in the private hosted repo:

- Gateway plumbing that serves a view to hosted Agents,
- the hosted tool that returns a sprint view (`aa__sprint_view`),
- policy: auth, tenancy, permissions, rate limits and audit,
- embedding a view in the hosted web app.

Rules for this package:

- A view's input is structural. The mapper takes a small board shape, not a store, so the local engine and the hosted service can both supply it. The package has no runtime dependency on a store or a database.
- A contract is versioned (`schemaVersion`) and ships as TypeScript types and a JSON Schema. A breaking change is a new version, not an edit.
- A contract lists every field it carries, and the mapper copies only those. Nothing else from a record reaches a view.
- No hosted-service code, hostnames, resource names or credentials, as for the rest of this repo.

The package starts private (`"private": true`). All `@unisoul-ai` packages share one version, and a package name that is new on npm cannot use trusted publishing for its first release (see [RELEASING.md](../../RELEASING.md)), so the release workflow skips it until a maintainer publishes the first version and makes it public.

## Consequences

- The agent guide's rule 4 now says this repo has no web app, but generic views live in `packages/views`. Hosted UI work needs a change here only when it changes a memory, Handoff or views contract.
- A views contract is a public contract like the memory and Handoff ones: change it here first, then consume it in the hosted service.
- Later slices add a UI toolchain (a component library and a bundler) to this one package. The other packages stay free of it.
- The hosted service depends on this package for the board, so it cannot ship a view change before this repo releases it.
