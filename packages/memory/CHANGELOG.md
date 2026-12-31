# Changelog

## 0.3.12 - 2026-12-31

- **Unisoul is the default for plans and docs (#68).** The shared Agent guidance (`agentLeadBlock`, `agentCompactLead`, `agentRules`, `agentFullRules` and `agentSchemaMarkdown`) now tells Agents to keep plans, tasks, sprints, specs and docs in Projects and Knowledge unless the user asks for another app or files, to read Knowledge and the project before tasks and questions, to update an existing record before creating one, and to reply with the Unisoul link.
- **Longer text (#68).** With the hosted tool names, `agentLeadBlock` is at most 512 characters (was about 450) and `agentCompactLead` at most 325 (was 190). A server that caps the size of its instructions may need to raise the cap. No fields, tool actions or store interfaces change.

## 0.3.11 - 2026-12-29

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.10 - 2026-12-29

- **Images and links from `file_content` (#64).** `file_content` returns a PNG, JPEG, WebP, GIF or AVIF image of up to 5 MiB in a new `images` field of the tool result, outside the JSON payload. For video, audio, PDF, larger images and other types, the new optional `resolveFileAccess` lets a server offer an expiring `download_url` with `expires_at`, or a `local_path` with `file_uri`. Archived Files get neither. Text and external Files read as before.
- **Behaviour change (#64).** `file_content` on an uploaded File that is not text used to fail with `validation_failed`. It is now a normal result.
- **`memoryToolContent` (#64).** Builds the MCP `content` array for a result: the JSON text, then any images. A server that sends only `payload` drops the image.
- **Safe inline types (#64).** `isInlineFileType`, `isInlineMediaType`, `isInlineImageType`, `isInlineVideoType` and `isInlineAudioType` say which types a browser may show in place. SVG, HTML, XHTML and unknown types must be downloads. The declared type is not checked against the bytes, so send `X-Content-Type-Options: nosniff`.
- **HTTP byte ranges (#64).** `parseByteRange` reads a `Range` header with one range and returns `ok` (206), `unsatisfiable` (416) or `none` (200).
- **File access tokens (#64).** `signFileAccessToken` and `verifyFileAccessToken` make and check HMAC-SHA256 signed tokens bound to an audience, workspace, File and expiry. They last 5 minutes by default and 10 at most. Both functions throw without a secret.
- **Local paths (#64).** New `getFileLocalPath` returns where a File's bytes are on this machine, after checking their hash. It is optional on `FileStore`, as is `localPath` on `BlobStore`, so existing implementations still compile.

## 0.3.9 - 2026-12-27

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.8 - 2026-12-27

- **External Files and hosting details (#59, `DEV-822`, ADR 0002 amendment).** A workspace File is uploaded bytes or **external**: a link (`sourceUrl`), a location in words or as a local path (`hostLocation`), or both, with no hash, size or blob. `linkFile` adds one and never touches the `BlobStore` or fetches anything. Any File can also record `hostProvider`, `hostLocation` and `externalId`; the provider is a known name (`google_drive`, `onedrive`, `sharepoint`, `dropbox`, `icloud`, `notion`, `figma`, `github`, `s3`, `azure_blob`, `gcs`, `local`, `web`, `other`) or a custom slug, and is worked out from `sourceUrl` when left out.
- **File actions (#59).** New `link_file`. `add_file` without content does the same when it has `source_url` or `host_location`, so `mime_type` is only required with content. `files` filters by `storage_kind` and `host_provider`, and its query also matches `host_provider`, `host_location` and `external_id`. `file_content` on an external File returns a normal result with `content_available: false` and where it is; `getFileContent` and `getFileText` fail with the new `file_external` error.
- **Nullable hash and size (#59).** `WorkspaceFile.sha256` and `sizeBytes` are `null` for external Files. External Files are one per normalized address in a workspace (archived included); location-only Files are never merged.
- **SQLite schema 6 (#59).** The `workspace_files` table is rebuilt with `storage_kind`, `normalized_source_url`, `host_provider`, `host_location` and `external_id`; existing rows stay uploaded Files and keep their citations. Opening a local database upgrades it in place.
- **Backends (#59).** New optional `getExternalFileByUrl`; a backend without it keeps uploaded Files and refuses `linkFile`. `runMemoryBackendConformance` takes `externalFiles: false` for that case.

## 0.3.7 - 2026-12-26

- **Immutable workspace Files (#56, `BRAIN-770`, ADR 0002).** New `workspace_files` store for raw source Files: bytes, SHA-256, filename, MIME type, source URL, title, summary and tags never change, and a File can only be archived or unarchived. One File per SHA-256 in a workspace. Bytes live behind a pluggable `BlobStore` (`put`, `get`, `has`, optional `delete`) with `MemoryBlobStore` and `LocalBlobStore` (a `memory-files/` folder next to `memory.db`). A File is at most 25 MiB.
- **Citations (#56).** Records cite Files, indexed both ways (`listRecordFiles`, `listFileCitations`). A `source` record's `fields.file_id` is kept in step as a citation. Lint gains `broken_citation` for a record that cites an archived File, and errors gain `file_content_unavailable`.
- **File actions (#56).** `files`, `file`, `file_content`, `file_citations`, `record_files`, `add_file`, `archive_file`, `unarchive_file`, `cite_file` and `uncite_file`. They are off unless a server passes `files: true`; the local MCP server does.
- **SQLite schema 5 (#56).** Additive; opening a local database upgrades it in place.
- **Conformance (#56).** `runMemoryBackendConformance` checks the eight optional File backend methods unless told `files: false`, and `runBlobStoreConformance` checks a blob store.
- **Schema Files default (#57, `BRAIN-772`).** `agentSchemaMarkdown` turns the Files pillar on by default for a local connection and leaves it off for hosted.

## 0.3.6 - 2026-12-26

- **Derived Knowledge vs Project space (#53).** Every record now carries a derived `space` (`'knowledge'` or `'project'`) on read, with optional explicit override via `fields.space` for non-project/task types. `search` and `getSummary` accept `space: 'knowledge' | 'project'`; without `space`, results are unchanged. New exports: `deriveMemorySpace`, `isMemorySpace`, `MEMORY_SPACES`.
- **Per-hub topic index (#53).** New `getHubIndex` / `memory` `action=hub_index` returns the Knowledge pages linked to a Knowledge Hub, grouped by type and topic (plus linked projects). New exports: `hubIndexView`, `hubIndexMarkdown`.
- **Wikilinks, aliases, and Knowledge types (#54).** `[[Title]]`, `[[#12]]`, `[[KEY-12]]`, and `[[target|label]]` in record bodies sync derived `mentions` links inside the write transaction, returning missing or ambiguous targets in `unresolvedLinks` / `unresolved_links`. Records support up to 10 `aliases`. Added Knowledge record types `person`, `concept`, and `source`, plus link types `references` and `supersedes` (with cycle rejection). Use `MEMORY_MANUAL_LINK_TYPES` for write tools since `mentions` is derived-only.
- **Graph reads and wiki lint (#54).** Added `memory` actions `backlinks`, `neighbours`, `graph`, `path`, and `lint` (read-only checks for `superseded_active`, `superseded_linked`, `broken_link`, `orphan_page`, `empty_page`, and `stale_page`). `MemoryStore` adds `getBacklinks`, `getGraph`, `getPath`, and `lint`. Optional `MemoryBackend.findRecordsByName` accelerates wikilink lookup.
- **SQLite schema 4 (#54).** Opening a local SQLite database upgrades it to schema 4 (widened type/link CHECKs and `aliases` column) in one transaction. An older version cannot open an upgraded file afterwards.

## 0.3.5 - 2026-12-26

- **Knowledge Hubs kept apart from other records (#50).** Every search hit has `isCompanyHub`, and `memory` `action=search` items carry `is_company_hub`, as `get` already does. `search` and `getSummary` take `hub: 'exclude' | 'only'`; on search it applies before paging, so pages stay full. With `hub`, the summary (`total`, `byType`, `byStatus`, the project list and each project's `taskCount`) covers the workspace without its hubs, or only its hubs. Any other value fails with `validation_failed` on field `hub`.
- **Hub URLs (#50).** With `webBaseUrl` set, hub records link to `<base>/my-anything/knowledge/<id>` on get, search, link ends, boards, sprints, write results and hub summaries. Other records keep `/my-anything/memory/<id>`. New exports: `knowledgeRecordUrl` and `recordUrl`.
- **Backends (#50).** `RecordFilter` has a new optional `excludeIds`. A backend with its own `findRecords` must apply it, or `hub: 'exclude'` returns hubs; the conformance suite now catches this. The SQLite and in-memory backends need nothing.
- **Shared Agent guidance (#51).** New `agent-guidance.ts` builds the workspace rules in one place: `agentLeadBlock` (about 450 characters), `agentCompactLead` (at most 190), `agentFullRules` / `agentRules`, `readToolTrigger`, `writeToolTrigger`, `agentSchemaMarkdown`, and the `LOCAL_AGENT_GUIDANCE` and `HOSTED_AGENT_GUIDANCE` tool names. Builders take the server's tool names and flags for wiki pages and Files.
- **Workspace context (#51).** `unisoul://workspace/context` adds "How to use this workspace", "## Active work" and "## Write back". Hubs are `###` headings under "## Knowledge Hubs". The document is at most 6 KB (`WORKSPACE_CONTEXT_MAX_BYTES`): hub text is shortened to fit and the other sections stay whole. New export `WORKSPACE_CONTEXT_DESCRIPTION`.
- **Active work (#51).** `memory` `action=hubs` also returns `active_projects` (up to 10) and `current_sprints` (up to 5). New export `listActiveWork`.
- **Tool descriptions (#51).** The read tool opens with when to call it, and the write tool asks for lasting findings as Knowledge notes linked `related_to` the hub. Display titles are now "Knowledge and Projects" and "Write Knowledge and Projects"; names and arguments are unchanged.
- **Write hint (#51).** `memory_write` adds one `hint` when it creates a decision or note that no Knowledge Hub links to, in a workspace that has hubs. A batch gets at most one, and a failed lookup never fails the write. New exports `hasUnlinkedKnowledge` and `UNLINKED_KNOWLEDGE_HINT`.
- `listSprints` with a `status` filter drops non-matching sprints before counting their tasks. Results are the same.

## 0.3.4 - 2026-12-25

- **Task statuses per project.** A project can define its own task statuses in `fields.statuses`: 1 to 20 of `{ key, label, category, tone? }`, in board order. `category` is `todo`, `active`, `waiting` or `done`, and `done` is what counts as finished. Its tasks then take those statuses only, and a new task starts in the first `todo` status (else the first one). `null` goes back to the defaults. Every project also has `archived`, which cannot be redefined. Projects that set nothing, and tasks with no project, keep the default statuses.
  - Removing a status is refused while tasks that are not archived still have it, and so is starting or stopping custom statuses while that would strand a task. Archived tasks never block a change; unarchive restores the earlier status, or the project's default one if that status has gone.
  - Moving a task to another project, or out of one, with `link` or `unlink` is refused when its status is not used there. Pass `status` to set a new one in the same write.
  - Boards carry each column's `label`, and its `category` and `tone` when it has them. A workspace sprint has the default statuses, then those of each project with a task in it, oldest project first. Projects that share a key share the column. Sprint counts and completion go by category.
  - New exports: `resolveProjectStatuses`, `allowedTaskStatuses`, `getStatusCategory`, `defaultTaskStatusForProject`, `projectStatusColumns`, `mergeStatusColumns`, `normalizeProjectStatuses`, `hasCustomStatuses`, `addStatusCount`, `MEMORY_DEFAULT_TASK_STATUS_DEFINITIONS`, and the `MemoryStatusProject` type. `isFinishedTaskStatus` now takes an optional project.
- **Read-only SQLite.** `SqliteMemoryStore` takes `readOnly: true`, which opens `memory.db` without writing to it (used by `unisoul memory import` previews). New export `ReadOnlyMemoryOpenError`.

## 0.3.3 - 2026-12-22

- **Knowledge Hubs.** A workspace can add records (normally notes) as Knowledge Hubs, the entry points Agents read before company, product or marketing work. A workspace can have several.
  - `memory_write` has two new actions: `add_company_hub` (`id`, optional `slug` and `display_order`; calling it on a hub changes its slug or order) and `remove_company_hub` (`id`). Both work inside `batch`. Archived records are refused. An archived hub is hidden from lists until it is unarchived.
  - `memory` has a new action `hubs`, and `get` now returns `is_company_hub` (and `company_hub` when it is one).
  - `MemoryStore` has three new methods: `listHubs`, `addHub` and `removeHub`. `getRecord` returns `hub`. Code that implements `MemoryStore` itself must add them; `LocalMemoryStore` and the stores built on it have them.
  - New exports for servers: `listKnowledgeHubs` (the `company_hubs` / `company_hub` summary, with a hint when there are none), `workspaceContextMarkdown`, `WORKSPACE_CONTEXT_URI` (`unisoul://workspace/context`), `WORKSPACE_CONTEXT_MIME_TYPE`, `knowledgeHubExcerpt`, `knowledgeHubsEmptyHint`, `normalizeHubSlug`, `normalizeHubDisplayOrder`, `hubView`, `compareHubs`, `ADD_COMPANY_HUB_ACTION`, `REMOVE_COMPANY_HUB_ACTION`, and the `MemoryHub*` and `KnowledgeHub*` types.
  - `MemoryBackend` has four new optional methods: `getHub`, `upsertHub`, `deleteHub` and `listHubs`. A backend without them keeps working, has no hubs and refuses hub writes. `SqliteBackend` and `InMemoryBackend` implement them. The conformance suite checks them unless you pass `hubs: false`.
  - SQLite schema 3 adds the `memory_hubs` table. Older databases upgrade in place when opened; no existing data changes. A database at schema 3 cannot be opened by an older version of this package.
  - `MEMORY_BATCH_ACTIONS` gains `add_company_hub` and `remove_company_hub`, and `MEMORY_LIMITS` gains `hubSlugMax` (80) and `hubsMax` (50 hubs in a workspace).
  - The `slug` argument in the `memory_write` schema now also accepts `null` (it clears a hub's slug).

## 0.3.2 - 2026-12-21

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.1

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.0

The engine runs on async storage, so the same rules run on SQLite locally and on Postgres in the hosted service. Breaking only for code that implements `MemoryBackend` or calls `MemoryEngine` directly; `MemoryStore` and the tools are unchanged.

### Breaking: migrating from 0.2.x

`MemoryStore`, `SqliteMemoryStore`, `InMemoryMemoryStore`, `LocalMemoryStore` and the `memory` / `memory_write` tools keep their API: if that is all you use, nothing changes. Two kinds of code need edits:

- **Code that calls `MemoryEngine` directly:** every method now returns a promise. Add `await`. Call `await engine.settled()` before closing the backend yourself.
- **Code that implements `MemoryBackend`:** methods may return promises, and `transaction(workspaceId, fn)` now passes `fn` a transaction handle and awaits it. Use the handle for every read and write inside the transaction, and serialize writes to one workspace (a lock or one connection). Set `concurrency: 'concurrent'` only if your backend isolates transactions itself. Then run `runMemoryBackendConformance` from `@unisoul-ai/memory/conformance` against it.

### Changes

- **Searches can run in the database.** Optional backend methods `findRecords`, `summarizeRecords` and `listAssigneeUsage` let a backend on a shared database filter, sort, page and count, so `search`, `summary` and `assignees` no longer load a whole workspace there. Without them the engine works as before. A text search now loads only the records that match. New exports `RecordFilter`, `RecordFind`, `RecordSort`, `RecordSortKey`, `recordFilterPredicate`, `compareRecordSortKeys`, `recordSortKey`, `recordSortOrder`, `recordPriorityRank`, `MemoryRecordSummary` and `MemoryAssigneeUsage`. The conformance suite checks the optional methods against the engine's own answers.
- **Notion markup matches the hosted service.** `body_format: 'notion'` never changes fenced code blocks or inline code; `<br>` becomes a space (it was a newline, which split list items and table rows); `{color="..."}` block attributes are removed; `<mention-date>` becomes its dates; `<database url>` becomes a link; children indented under a toggle or callout lose one level of indent.
- **Same behaviour as the hosted service.** These change what you see:
  - `sprint_merge` moves the tasks of completed source sprints too (ADR 0132). Completed sources stay completed and are marked merged; planned sources are archived as merged. A merged completed sprint can be merged again; an archived one cannot. Task revisions record `sprint_merge` unless you pass a reason. Up to 50 source sprints (was 20).
  - `board` counts the whole sprint, also when it shows one project, and orders tasks in a status by manual order, then priority, then most recent.
  - `sprints` with `scope: 'all'` lists workspace sprints first, then each project's.
  - Search hits' `sprint` carries `slug`.
  - An update may give `assignee` on the change itself, as well as in `patch` (not both).
- **Host hooks.** `members` may be a lookup per workspace, sync or async. New `agents` option (a list or a per-workspace lookup): an Agent assignee must be on it (else `validation_failed`, as for a member), takes its name from it, and the assignees list shows those Agents. New `authorizeWrite(workspaceId, actor)`: runs once at the start of each write (a batch counts as one), can refuse it by throwing, or return the actor to write as. All are optional; local memory behaves as before.
- **Backend conformance suite.** `@unisoul-ai/memory/conformance` exports `runMemoryBackendConformance`, which checks a `MemoryBackend` (storage methods, ordering, rollback, workspace isolation, the agreed snapshot hash) and runs the engine over it end to end. The built-in backends run it in CI. `listLinks` order (oldest first) and `listRecords` (any order) are now part of the documented contract.
- **Async storage backends.** `MemoryBackend` methods may return promises, so the engine can run on a networked database such as Postgres. `transaction(workspaceId, fn)` now passes `fn` a transaction handle and awaits it; a backend must serialize writes to one workspace. New optional `concurrency` (`serial`, the default, or `concurrent`). The SQLite and in-memory backends keep answering synchronously. The engine runs operations one at a time on a `serial` backend, as before, and lets them overlap on a `concurrent` one; `MemoryEngine.settled()` waits for every started operation, and `close()` uses it. Breaking only for code that implements `MemoryBackend` or calls `MemoryEngine` directly: `MemoryEngine` methods are now async. `MemoryStore` is unchanged.

## 0.2.1

- No changes. Released with the other `@unisoul-ai` packages, which now share one version.

## 0.2.0

First release on npm. It includes everything below and the 0.2.0-beta.0 notes, which were never published on their own. All `@unisoul-ai` packages are now released together at one version, starting with 0.2.0.

Project-management parity with the hosted Unisoul service. Every change is additive: existing arguments and response fields keep working.

- **Readable refs.** Every record gets a workspace-wide `number`; projects get a `key` (derived from the title initials, e.g. Development -> DEV, or set with `key`). A record inside a project has the ref `DEV-12`, others `#12`. Any id argument takes a uuid, `KEY-n`, `#n` or `n`; old refs keep resolving after a move. A search query that is exactly a ref returns that record first.
- **Web links.** With the `webBaseUrl` option, records, link ends, search hits, sprints and board items carry `url`.
- **Workspace sprints.** `projectId` is optional on sprints: a workspace sprint takes tasks from any project. New `getBoard` (read `board`), `mergeSprints` (write `sprint_merge`), and `listSprints` without a project (workspace sprints, or `scope: 'all'`).
- **Sprint labels.** Sprints carry `label`: Current, Next, Future or Done. Filters accept `current`, `next`, `future` and `done`.
- **Batch writes.** `commitBatch` and write action `batch`: up to 100 operations, atomic by default, with `@client_ref` ids.
- **Reasons.** `reason` is optional for link, sprint_create, sprint_start, sprint_assign and sprint_merge (stored as the action name), and required for sprint_complete (except dry runs). A missing-arguments error names every missing argument.
- **Assignees.** Tasks take `assignee` as an Agent (`{agent_connection_id, name}`), a member (`{user_id}`, when the host passes `members`), text or null. Responses carry `assignee: {kind, id?, name}`; `fields.assignee` still holds the name. Search takes `assigneeId` and `assignedToMe`; new read `assignees`.
- **No default priority.** New tasks without a priority have none (`priority: null` in responses), `fields.priority: null` clears it, `priority=none` finds them, and `sort: 'priority'` puts them after low. Existing data is unchanged.
- **Notion markup.** `normalizeNotionMarkup(md)` and `body_format: 'notion'` on create, update and batch.
- **Hosted parity follow-up.** `sprint_merge` refuses active source sprints (complete them first). The `batch` tool result names the client_ref map `refs`. Project keys use the hosted rule (initials, or the first three characters of one word; PRJ when shorter than 2). A project also resolves by its key (`DEV`) in any id argument. `client_ref` may contain `:`.
- **SQLite schema 2.** Existing databases upgrade in place on open: numbers by creation time, project keys from title initials, and free-text assignees linked to an Agent when exactly one Agent that wrote to the memory has that name.
- Depends on `@unisoul-ai/knowledge` 0.2.0.

### Security

- `memory.db` and its WAL files are owner-only (0700 folder, 0600 files) anywhere inside `$UNISOUL_HOME`, not only at `~/.unisoul/memory.db`. New `privateFiles` option on `SqliteMemoryStore` and `isUnderUnisoulHome` helper, matching `@unisoul-ai/handoff`. The default `~/.unisoul/memory.db` stays owner-only even when `$UNISOUL_HOME` points elsewhere.

## 0.2.0-beta.0 (not published)

- First release: projects, tasks, notes and decisions with revisions, archive and unarchive, links (`contains`, `depends_on`, `related_to`), sprints and full-text search.
- `MemoryStore` interface with `SqliteMemoryStore` (one file, `node:sqlite`, FTS5) and `InMemoryMemoryStore`.
- Transport-agnostic `memory` and `memory_write` tool definitions and handler.
