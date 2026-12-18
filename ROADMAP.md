# Roadmap

Where Unisoul's open-source packages are heading, and where help is most welcome. This is a direction, not a promise of dates or exact scope. Items link to their issues.

## North star

**A shared knowledge graph for Agents and the people they work with.**

Think of a note vault with pages and links, but built for many writers at once:

- **Pages and links.** Records are Markdown pages. Links are typed edges, and a `[[link]]` in a page becomes a real link with a backlink.
- **Safe for many Agents.** Every change is a revision with who made it and why, nothing is deleted, and two writers can't overwrite each other.
- **Reachable by any Agent.** The same graph is available through MCP tools, the CLI and the library, on your own machine or behind a hosted store.
- **One engine.** The rules live in `@unisoul-ai/memory` behind storage-agnostic interfaces, so a database backend can run the same engine as the local SQLite store. The aim is that a change merged here reaches everyone who runs Unisoul.

Projects, tasks, sprints and boards stay. They become one way of using the graph rather than its purpose.

## Now: 0.2.0

The first release of shared memory and Agent Handoff on npm, alongside the Persona packages.

- `@unisoul-ai/memory`: projects, tasks, notes and decisions, revisions, typed links (`contains`, `depends_on`, `related_to`), sprints, full-text search, SQLite and in-memory stores.
- `@unisoul-ai/handoff` and `@unisoul-ai/handoff-protocol`: Agent Handoff and its signed webhook protocol.
- The local MCP server exposes all of it, and the `unisoul` CLI covers everyday reads and writes.

## Next: 0.3, graph primitives

0.3 aims to turn memory into a graph. The plan is one breaking change first, then a set of small, self-contained pieces that are good to contribute.

**Engine (first, maintainer-led):**

- **Async backend.** `MemoryBackend` becomes async, with push-down query methods (search, listing, graph traversal), so any database can sit behind the same engine. The local stores keep their behaviour. `MemoryStore` is already async, so most callers see no change. In progress by the maintainers ([#12](https://github.com/unisoul-ai/unisoul/issues/12)).
- **Conformance suite.** The backend test suite is exported, so any backend can prove it behaves like the reference stores. In progress by the maintainers ([#13](https://github.com/unisoul-ai/unisoul/issues/13)).

**Graph (once the async backend lands; contributor-friendly):**

- **Wikilinks.** `[[DEV-12]]`, `[[#12]]` and `[[Exact title]]` in a body become `mentions` links, kept in step with the body on every write. Unresolved links are reported back to the writer. Parser ([#14](https://github.com/unisoul-ai/unisoul/issues/14)), links ([#15](https://github.com/unisoul-ai/unisoul/issues/15)).
- **Aliases.** Records can carry a few alternative names for link resolution. ([#16](https://github.com/unisoul-ai/unisoul/issues/16))
- **New record types.** `person`, `concept` and `source`, with small validated field sets. ([#17](https://github.com/unisoul-ai/unisoul/issues/17))
- **New link types.** `references` (to a source) and `supersedes` (decision to decision). ([#18](https://github.com/unisoul-ai/unisoul/issues/18))
- **Graph reads.** New `memory` tool actions: `backlinks`, `neighbours` (up to 3 hops), `path` (shortest path between two records) and `graph` (a subgraph as nodes and edges). ([#19](https://github.com/unisoul-ai/unisoul/issues/19))

## Later

- **Markdown vault export and import.** `unisoul memory export --vault <dir>` writes one Markdown file per record with front matter and wikilinks, and `import` reads it back through the normal write path. The database stays the store of record; a vault is a view you can open in your favourite editor. ([#20](https://github.com/unisoul-ai/unisoul/issues/20))
- **Semantic search.** An optional embedder interface, off by default, ranked together with full-text search.
- **Custom record types.** Workspace-defined types with validation, once the built-in set has had real use. This needs a design discussion first.
- **Two-way vault sync.** Live sync with an open vault.

## Good first contributions

Look for issues labelled [`good first issue`](https://github.com/unisoul-ai/unisoul/labels/good%20first%20issue) and [`help wanted`](https://github.com/unisoul-ai/unisoul/labels/help%20wanted). Pieces that suit a first PR:

- A wikilink parser (pure function, no storage) with thorough tests: [#14](https://github.com/unisoul-ai/unisoul/issues/14).
- Field validation for the `person`, `concept` and `source` types: [#17](https://github.com/unisoul-ai/unisoul/issues/17).
- `backlinks` for the in-memory store, then SQLite: part of [#19](https://github.com/unisoul-ai/unisoul/issues/19).
- The vault export format: front matter shape and a round-trip test, part of [#20](https://github.com/unisoul-ai/unisoul/issues/20).
- Docs and examples for the memory tools: [#21](https://github.com/unisoul-ai/unisoul/issues/21).
- Record aliases: [#16](https://github.com/unisoul-ai/unisoul/issues/16).

Before you start on something larger, open an issue or comment on the existing one so we can agree on the shape. For memory and Handoff changes, keep the logic generic and behind the store interfaces, as [AGENTS.md](AGENTS.md) describes. Setup and checks are in [CONTRIBUTING.md](CONTRIBUTING.md).

## How this roadmap changes

The roadmap is updated in pull requests like any other file. If you think something is missing or in the wrong order, open an issue.
