# @unisoul-ai/memory

Shared memory for Agents: projects, tasks, notes, decisions, people, concepts and sources that every Agent on a machine can read and write, linked into one graph. Every change is a revision with who made it and why, nothing is ever deleted, and two Agents editing the same record cannot overwrite each other. Runs locally in one SQLite file, with no Unisoul account.

## Install

```sh
npm install @unisoul-ai/memory
```

Node.js 22.16 or later (it uses the built-in `node:sqlite`). ESM only. Licensed under Apache-2.0.

Most people use memory through the [local MCP server](../mcp-local) (`memory` and `memory_write` tools) or the [CLI](../cli) (`unisoul memory ...`). Both use the same database, `~/.unisoul/memory.db` by default.

## What it stores

| Type       | Statuses                                                                         | Fields                                                                                      |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `project`  | `planned` (default), `active`, `paused`, `done`, `archived`                      | `statuses` (its own task statuses)                                                          |
| `task`     | `not_started` (default), `in_progress`, `waiting`, `on_hold`, `done`, `archived` | `priority` (`urgent`, `high`, `medium`, `low`, or none), `area`, `assignee`, `due`, `order` |
| `note`     | `active`                                                                         | `space` (`knowledge` or `project`; normally left out)                                       |
| `decision` | `proposed` (default), `accepted`, `superseded`                                   | `decided_on`, `space`                                                                       |
| `person`   | `active`                                                                         | `role`, `org`, `space`                                                                      |
| `concept`  | `active`                                                                         | `space`                                                                                     |
| `source`   | `active`                                                                         | `url` (http or https), `author`, `published_on`, `file_id` (a File), `space`                |

Every record has a title (1 to 200 characters), a Markdown body (up to 100,000 characters), up to 20 lower-case tags, up to 10 `aliases` (other names for wikilinks, left out when there are none) and a revision number.

- **Numbers and refs.** Every record gets a `number`, unique in the workspace and never reused. Projects get a `key` (2 to 6 upper-case letters or digits, starting with a letter), derived from the title when not given: initials of two or more words (Website relaunch -> `WR`, up to 6), else the first three characters of the one word (Development -> `DEV`); leading digits are dropped and anything shorter than 2 characters becomes `PRJ`; deduped with a number (`DEV2`). The rule is the same as the hosted service's. A record inside a project has the ref `<key>-<number>` (`DEV-12`), any other record `#<number>`. Every id argument takes a uuid, `DEV-12`, `#12` or `12`, and a project also resolves by its key written in capitals (`DEV`); because numbers are workspace-wide, a task moved to another project keeps its number and its old ref still resolves.
- **Priority.** A task without a priority has none (reads return `priority: null`); `fields.priority: null` clears it. Search `priority: 'none'` finds those tasks, and `sort: 'priority'` lists urgent first and no priority after low.
- **Assignees.** A task's assignee is an Agent (`{ agentConnectionId, name }`; locally any Agent id, and the name is needed only the first time), a workspace member (`{ userId }`, only when the host passes `members`), free text, or `null`. Reads return `assignee: { kind: 'agent' | 'member' | 'text', id?, name }`; `fields.assignee` always holds the name. Search takes `assigneeId` and `assignedToMe` (the calling Agent by id, else by name).
- **Web links.** With `webBaseUrl` set, records, link ends, search hits, sprints and board tasks carry `url`: `<base>/my-anything/memory/<id>` for records, `<base>/my-anything/knowledge/<id>` for records that are Knowledge Hubs, the project page with `?sprint=<slug>` for project sprints, and `<base>/my-anything/memory/sprints/<id>` for workspace sprints. Without it, there is no `url`.

- **Revisions.** Every create, update, archive and unarchive writes a revision with a snapshot of the record, a SHA-256 of the snapshot, the actor, the client and the reason. Updates need the revision you last read (`expectedRevision`) and a reason; a stale revision fails with `revision_conflict` and returns the current record.
- **Archive, never delete.** Archiving hides a record from search and blocks edits. `archived` is set by archiving, never by an update, and unarchive restores the status the record had before.
- **Links.** Unlinking keeps the link row with who removed it and why. Link changes never bump a record's revision.

  | Link type    | From, to                                                                              | Read from the other end |
  | ------------ | ------------------------------------------------------------------------------------- | ----------------------- |
  | `contains`   | project to any other type; one parent each, `replaceParent` moves a record            | part of                 |
  | `depends_on` | task to task, cycles refused                                                          | blocks                  |
  | `related_to` | any two records, stored once, shown from both ends                                    | related                 |
  | `references` | any record to a `source`                                                              | referenced by           |
  | `supersedes` | new decision to old decision, cycles refused. The old one's status is yours to change | superseded by           |
  | `mentions`   | derived from the `[[wikilinks]]` in the body; cannot be made or removed by hand       | mentioned by            |

- **Wikilinks.** `[[Title]]`, `[[#12]]`, `[[DEV-12]]` and `[[target|label]]` in a body become `mentions` links, in the same transaction as every create, update and unarchive: new ones are added, ones no longer in the body are soft-removed, and other link types are never touched. Code spans, fenced code and `\[[escaped]]` links are ignored.
  - **Refs** resolve exactly. `KEY-n` needs a key a project in the workspace has, or one the record's project had before, so `[[GPT-5]]` is a name and not record 5.
  - **Names** match titles in any case, then `aliases`. A live record comes before an archived one, and another record before the page itself.
  - **Unresolved** targets (nothing, or several records, have that name) come back in the write result as `unresolvedLinks`: `[{ target, reason: 'missing' | 'ambiguous', line }]`. A batch reports them as they stand after its last operation.
  - **Later pages.** When a record is created, renamed or given an alias, pages already naming it are linked. They are found with the text search, so a name with no searchable word waits for that page's next write.
  - **Renames** do not rewrite bodies. Links to the old title stay until the page naming it is next saved, and lint reports them. Add the old title as an alias to keep them.
  - **Older bodies**, saved before this version, get their links when they are next saved.
- **Graph reads.** `getBacklinks` returns a record's incoming links grouped by type, with the line of each mention. `getGraph` returns the records within 1 to 3 links as `{ nodes, edges }`, at most 200 nodes, filtered by `linkTypes` and `types` (a record the filter leaves out is not passed through either). `getPath` finds a shortest path of up to 4 links. All follow links in both directions and leave out archived records unless `includeArchived` is set; `getBacklinks` and `getGraph` take `includeRemoved` for removed links. `truncated` says when a cap cut something off.
- **Files.** Raw sources that Knowledge cites, uploaded or linked. `linkFile` records a file hosted elsewhere. `addFile` stores bytes or text (up to 25 MiB) with a filename, MIME type, SHA-256 and optional title, summary, source URL and tags. See [Files](#files).
- **Lint.** `lint({ id?, staleDays?, limit? })` lists what needs tidying and changes nothing. See [Graph and lint actions](#graph-and-lint-actions).
- **Sprints.** A project's tasks can be grouped into sprints: `planned`, then `active` (one per project), then `completed`. Completing a sprint moves unfinished tasks to the backlog or the next sprint without changing their status. Completed sprints are read-only; only planned sprints can be archived.
- **Workspace sprints.** A sprint with no project is a workspace sprint: it takes tasks from any project (or none), and one can be active alongside each project's active sprint. A task can be in a sprint of its own project or in any workspace sprint. `mergeSprints` folds duplicate sprints into one: planned sources move all their tasks to the target and are archived; completed sources keep their tasks and are marked `mergedIntoSprintId`; active sources are refused (complete them first).
- **Sprint labels.** Stored statuses stay `planned`, `active` and `completed`. Reads add `label`: active is `Current`, the first planned sprint by position (in its project, or among workspace sprints) is `Next`, later planned sprints are `Future`, completed is `Done`. Sprint filters take `current`, `next`, `future` and `done` too.
- **Knowledge Hubs.** A workspace can add records (normally notes) as Knowledge Hubs: the entry points Agents read before company, product or marketing work. A workspace can have several, for example one per company that shares it. `addHub({ id, slug?, displayOrder? })` adds one, or changes the slug or order of a record that already is one; `removeHub({ id })` removes the hub entry and leaves the record alone; `listHubs()` returns them by `displayOrder`, then by when they were added. A new hub goes last. Slugs are optional and unique in the workspace. Archived records are refused, and an archived hub is hidden from the list until it is unarchived. `getRecord` returns `hub` (the entry, or `null`) and every search hit has `isCompanyHub`; both stay set while a hub is archived. `search` and `getSummary` take `hub`: `exclude` leaves hubs out, `only` covers just them, and without it all records count. A hub links to projects, personas and docs with ordinary `related_to` links.
- **Knowledge and Project spaces.** Every record is in one space, `knowledge` or `project`, derived when it is read, so nothing is moved or rewritten. The first rule that applies wins:
  1. An explicit marker: `fields.space` on anything but a project or task (`null` clears it).
  2. A Knowledge Hub is knowledge, whatever its type and wherever it sits.
  3. Projects and tasks are project, also when a hub links to them.
  4. A note or decision contained in a project is project, also when a hub links to it.
  5. Every other note or decision is knowledge, linked to a hub or not.
  6. People, concepts and sources are knowledge, also inside a project: they outlive it.

  `search` and `getSummary` take `space`; without it all records count, as before. `getRecord` returns `space`, and search hits carry it when the search filtered by it. `deriveMemorySpace` is the rule on its own. Storage backends need no change: the engine applies the filter.

- **Hub index.** `getHubIndex(id, { includeArchived? })` returns the Knowledge pages linked to a hub (either direction), grouped by type and by topic (tag), with excerpts, link counts and totals. Linked records in the project space are only counted (`totals.otherLinked`). A record that is not a hub is refused, and archived pages and hubs need `includeArchived`. `hubIndexMarkdown(index)` renders it as an `index.md`. At most `HUB_INDEX_PAGES_MAX` (500) pages are listed, most recently updated first; `truncated` says when there are more, and counts still cover them.
- **Task statuses per project.** A project can define its own task statuses in `fields.statuses`: 1 to 20 of `{ key, label, category, tone? }`, in board order. A key is lowercase letters and digits joined by single underscores (`followed_up`). `category` is `todo`, `active`, `waiting` or `done`, and `done` is what counts as finished. Its tasks then take those statuses only, and a new task starts in the first `todo` status (else the first one). `null` goes back to the defaults. Every project has `archived` as well, and it cannot be redefined. Projects that set nothing, and tasks with no project, use the statuses in the table above.
  - **Removing a status** is refused while tasks that are not archived still have it, and so is starting or stopping custom statuses while that would strand a task. Add the new statuses, move the tasks, then remove the old ones.
  - **Archived tasks** hold `archived`, so they never block a change. Unarchive restores the earlier status, or the project's default one if that status has gone.
  - **Moving a task** to another project, or out of one, is refused when its status is not used there. Pass `status` on the `link` or `unlink` to set a new one in the same write.
  - **Helpers**, for stores and hosts that need the same rules: `resolveProjectStatuses`, `allowedTaskStatuses`, `getStatusCategory`, `isFinishedTaskStatus`, `defaultTaskStatusForProject`, `projectStatusColumns`, `mergeStatusColumns`, `normalizeProjectStatuses` and `hasCustomStatuses`.
- **Boards.** `getBoard` returns a sprint's tasks grouped by status, each with its project's id, title, key and ref. Each column has a `label`, and a `category` and `tone` when it has them. A project's board (a project sprint, or `projectId`) has that project's statuses. A workspace sprint has the default statuses, then those of each project with a task in it, oldest project first. Projects that share a key share the column. `archived` is last.
- **Batches.** `commitBatch` runs up to 100 operations. Atomic (the default) runs them in one transaction (SQLite) or with a snapshot and rollback (in-memory): the first failure saves nothing and its error names the operation `index`. With `atomic: false` each operation commits or fails on its own. An operation can set `clientRef` (letters, digits, `_ . : -`), and later operations use `@<clientRef>` in any id. The `batch` tool result maps each `client_ref` to its id and ref in `refs`.
- **Notion markup.** `normalizeNotionMarkup(md)` turns Notion-flavoured markup into Markdown: `<b>`, `<i>`, `<s>` and `<code>` into emphasis, `<toggle>`/`<details>` into a heading and its content, `<callout>` into a blockquote, `<mention-*>`/`<page url>` into links; `<br>` and colour spans are dropped and unknown tags kept. It is pure and idempotent. The tools take `body_format: 'notion'` to run it before saving.
- **Search.** Full-text search over title and body (SQLite FTS5 with stemming; title matches rank higher). Quoted phrases, `or` and `-word` work, and a query that is exactly a ref puts that record first. Without a query, search lists records newest-updated first, or by `fields.order` inside a project, or by priority with `sort: 'priority'`. Filters: type, status, priority (or `none`), tag, project, assignee, `assigneeId`, `assignedToMe`, area, `updatedSince`, sprint (`backlog`, `active`/`current`, `next`, `future` or a slug).
- **No secrets.** Writes whose title, body, tags or aliases, or a person's or source's fields, look like a secret or credential are refused with `secret_detected` (the check from `@unisoul-ai/knowledge`).

## Store API

```ts
import { SqliteMemoryStore } from '@unisoul-ai/memory';

const memory = new SqliteMemoryStore({
  // path: './memory.db',                      default: $UNISOUL_MEMORY_DB, else ~/.unisoul/memory.db
  defaultActor: { name: 'Release bot', client: 'release-bot' },
  // webBaseUrl: 'https://unisoul.example',    adds `url` to records and sprints
});

const { record: project } = await memory.commitChange({
  change: { kind: 'create', type: 'project', title: 'Website relaunch' },
});
const { record: task } = await memory.commitChange({
  change: {
    kind: 'create',
    type: 'task',
    title: 'Write the launch post',
    parentProjectId: project.id,
    fields: { priority: 'high', assignee: 'Claude' },
  },
});
await memory.commitChange({
  change: {
    kind: 'update',
    id: task.id,
    expectedRevision: task.revision,
    reason: 'Drafted',
    patch: { status: 'in_progress' },
  },
});

const { items } = await memory.search({ query: 'launch post' });
await memory.getRecord('WR-2'); // the task, by ref
const history = await memory.getHistory(task.id);
await memory.close();
```

`InMemoryMemoryStore` has the same behaviour without a file, for tests.

Opening an older database upgrades it in place. Schema 2: records are numbered per workspace by creation time, projects get keys from their titles, and a task's free-text assignee is linked to an Agent when exactly one Agent that wrote to the memory has that name. The text stays. Schema 3 adds the Knowledge Hub table and changes no existing data. Schema 4 adds `aliases`, the `person`, `concept` and `source` types and the new link types; it rebuilds the records and links tables with every row unchanged.

Several processes can open the same file at once (for example the MCP server and the CLI). Writes take SQLite's write lock, so they never interleave, and revisions catch edits made from stale reads.

### The MemoryStore interface

Both stores implement `MemoryStore`, so other storage (for example a hosted database) can sit behind the same tools:

```ts
interface MemoryStore {
  commitChange(input: CommitChangeInput): Promise<CommitResult>;
  getRecord(id: string, scope?: MemoryScope): Promise<MemoryRecordWithLinks>;
  search(options?: MemorySearchOptions, scope?: MemoryScope): Promise<MemorySearchResult>;
  getHistory(
    id: string,
    options?: MemoryHistoryOptions,
    scope?: MemoryScope,
  ): Promise<MemoryRevision[]>;
  getParentProjects(
    ids: readonly string[],
    scope?: MemoryScope,
  ): Promise<Map<string, MemoryParentProject>>;
  getSummary(options?: MemorySummaryOptions, scope?: MemoryScope): Promise<MemorySummary>;
  listSprints(
    projectId: string | null | undefined, // none: workspace sprints, or every sprint with scope 'all'
    options?: MemorySprintListOptions, // includeArchived, scope, status
    scope?: MemoryScope,
  ): Promise<MemorySprintWithCounts[]>;
  getSprint(ref: MemorySprintRefInput, scope?: MemoryScope): Promise<MemorySprintDetail>;
  getBoard(input: MemoryBoardInput, scope?: MemoryScope): Promise<MemoryBoard>;
  listAssignees(scope?: MemoryScope): Promise<MemoryAssigneeOption[]>;
  previewSprintCompletion(
    sprintId: string,
    scope?: MemoryScope,
  ): Promise<MemorySprintCompletionPreview>;
  createSprint(input: MemorySprintCreateInput, context?: MemoryWriteContext): Promise<MemorySprint>;
  updateSprint(input: MemorySprintUpdateInput, context?: MemoryWriteContext): Promise<MemorySprint>;
  startSprint(
    input: { sprintId: string; reason?: string },
    context?: MemoryWriteContext,
  ): Promise<MemorySprint>;
  assignSprint(
    input: MemorySprintAssignInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintAssignResult>;
  completeSprint(
    input: MemorySprintCompleteInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintCompleteResult>;
  archiveSprint(
    input: { sprintId: string; reason: string },
    context?: MemoryWriteContext,
  ): Promise<MemorySprintArchiveResult>;
  mergeSprints(
    input: MemorySprintMergeInput,
    context?: MemoryWriteContext,
  ): Promise<MemorySprintMergeResult>;
  commitBatch(input: MemoryBatchInput, context?: MemoryWriteContext): Promise<MemoryBatchResult>;
  listHubs(options?: MemoryHubListOptions, scope?: MemoryScope): Promise<MemoryHubEntry[]>;
  getHubIndex(
    id: string,
    options?: MemoryHubIndexOptions,
    scope?: MemoryScope,
  ): Promise<MemoryHubIndex>;
  addHub(input: MemoryHubAddInput, context?: MemoryWriteContext): Promise<MemoryHubAddResult>;
  removeHub(
    input: MemoryHubRemoveInput,
    context?: MemoryWriteContext,
  ): Promise<MemoryHubRemoveResult>;
  getBacklinks(
    id: string,
    options?: MemoryBacklinksOptions, // linkTypes, includeArchived, includeRemoved
    scope?: MemoryScope,
  ): Promise<MemoryBacklinks>;
  getGraph(
    id: string,
    options?: MemoryGraphOptions, // depth, limit, types, and the options above
    scope?: MemoryScope,
  ): Promise<MemoryGraph>;
  getPath(
    fromId: string,
    toId: string,
    options?: MemoryPathOptions, // depth, linkTypes, includeArchived
    scope?: MemoryScope,
  ): Promise<MemoryPath>;
  lint(options?: MemoryLintOptions, scope?: MemoryScope): Promise<MemoryLintReport>;
  // and the FileStore methods, see Files
  close(): Promise<void>;
}
```

`search` takes `{ workspaceId?, actor? }` as its second argument; the actor is only used by `assignedToMe`. `scope.workspaceId` and `context.actor` are optional. Local stores have one implicit workspace (`LOCAL_WORKSPACE_ID`) and a default actor (`{ name: 'Agent' }`); a multi-workspace store passes the workspace on every call, and an id from another workspace reads exactly like a missing one.

Expected failures throw `MemoryError` with a stable `code`: `validation_failed`, `secret_detected`, `not_found`, `revision_conflict`, `record_archived`, `link_rule_violation`, `parent_conflict`, `cycle_detected`, `sprint_active_conflict`, `sprint_completed`, `sprint_rule_violation`, `file_content_unavailable` or `file_external`. `details.field` names the bad argument when there is one.

### Files

A File is a raw source: a report, an export, an interview. It never changes once it is added. A new version is a new File, and the old one can be archived. ([ADR 0002](https://github.com/unisoul-ai/unisoul/blob/main/docs/decisions/0002-workspace-files.md))

```ts
const { file, created } = await memory.addFile({
  filename: 'churn-q3.csv',
  mimeType: 'text/csv',
  content: await readFile('churn-q3.csv'), // bytes, or text
  title: 'Churn, Q3',
});
await memory.citeFile({ recordId: 'DEV-12', fileId: file.id, reason: 'rows 10 to 40' });

// A file hosted elsewhere: a link, a location, or both. No content is stored.
await memory.linkFile({
  filename: 'Pitch deck',
  sourceUrl: 'https://docs.google.com/presentation/d/1aBcD/edit',
  hostLocation: 'Shared Drive / Decks / 2026',
});

await memory.listRecordFiles('DEV-12'); // the Files a record cites
await memory.listFileCitations(file.id); // the records that cite a File
```

| Method                                 | What it does                                                                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `addFile`                              | Adds a File. Bytes the workspace already has return that File unchanged, with `created: false`; an archived one stays archived.                                                                                                            |
| `linkFile`                             | Adds an external File from a `sourceUrl`, a `hostLocation` or both. An address the workspace already links to returns that File, with `created: false`. `mimeType` is optional.                                                            |
| `getFile`, `getFileContent`            | The details; the bytes, checked against the hash. Missing or damaged content fails with `file_content_unavailable`, and adding the original again repairs it. An external File fails with `file_external`, and `details` says where it is. |
| `getFileText`                          | Part of a text File (`text/*`, JSON, XML, YAML) as a string, with `offset` and `maxChars`. Bytes that are not UTF-8 read as U+FFFD, with `lossy: true`.                                                                                    |
| `getFileLocalPath`                     | The path of an uploaded File's bytes on this machine, checked against the hash, for reading only. `null` when the blob store does not keep local files. Optional on `MemoryStore`.                                                         |
| `listFiles`                            | Newest first, by page. `query` matches the filename, title, summary, source URL, hosting details and tags, not the content. Filters: `tag`, `mimeType` (`text/csv` or `image/*`), `storageKind`, `hostProvider` and `includeArchived`.     |
| `archiveFile`, `unarchiveFile`         | Hide a File from lists, and bring it back. Its content and citations stay.                                                                                                                                                                 |
| `citeFile`, `unciteFile`               | Add or soft-remove a citation, from any type of record. Neither the File nor the record's revision changes.                                                                                                                                |
| `listRecordFiles`, `listFileCitations` | Citations from either end. `getRecord` also returns `files` when the record cites any.                                                                                                                                                     |

Both kinds of File (`storageKind` is `uploaded` or `external`) can say where the original is hosted:

- `hostProvider`: `google_drive`, `onedrive`, `sharepoint`, `dropbox`, `icloud`, `notion`, `figma`, `github`, `s3`, `azure_blob`, `gcs`, `local`, `web`, `other`, or your own short slug. Left out, it is worked out from `sourceUrl`.
- `hostLocation`: where it is, in words or as a local path (at most 500 characters). `sourceUrl` only takes http(s) addresses.
- `externalId`: the host's own id for it (at most 255 characters).

An external File has `sha256: null` and `sizeBytes: null`. Addresses are compared without their fragment, default port and one trailing slash of the path, and with the scheme and host in lower case (`normalizeFileSourceUrl`). External Files with only a location are never merged.

A source can name its File in `fields.file_id`. That is a citation too, and it follows the field.

Bytes live in a `BlobStore`, addressed by workspace and hash. `SqliteMemoryStore` keeps them in a folder next to the database, named after it: `~/.unisoul/memory-files` for `memory.db`. **Back up both.** Pass `blobs` to use another store: `LocalBlobStore`, `MemoryBlobStore`, or your own `put`, `get`, `has` and optional `delete`. Check your own with `runBlobStoreConformance` from `@unisoul-ai/memory/conformance`.

### Storage backends

Every store runs the same engine, so the rules (validation, revisions, links, sprints, refs, the secret check) live in one place. Storage sits behind `MemoryBackend`, which only stores and queries rows. `SqliteBackend` and `InMemoryBackend` ship here; any other storage, such as Postgres, implements the same interface and runs under `LocalMemoryStore`:

```ts
const store = new LocalMemoryStore(new MyPostgresBackend(pool), { workspaceId });
```

A backend method may answer directly or with a promise. `transaction(workspaceId, fn)` runs `fn` against a transaction handle and commits only if it settles without an error. Writes to one workspace must be serialized (one connection, a write lock, or a per-workspace advisory lock), because the engine checks its rules by reading, then writing. A backend that isolates its own transactions sets `concurrency: 'concurrent'`, and the store lets calls overlap; otherwise the store runs them one at a time.

Searches, the summary and the assignee list cover a whole workspace. By default the engine loads the workspace's records and filters them itself, which is fine for one person's SQLite file. A backend on a shared database should also implement the optional `findRecords`, `summarizeRecords` and `listAssigneeUsage`, so the database filters, sorts, pages and counts instead. `findRecords` gets a `RecordFilter`, a sort (`recent`, `priority` or `order`), a cursor key and a limit; `recordFilterPredicate` and `compareRecordSortKeys` are the reference for what each means. Every condition in the filter must be applied, including `excludeIds`, which `hub: 'exclude'` uses.

Wikilinks look records up by name. Without help the engine loads the workspace's records whenever it saves a body that has wikilinks to names, so a shared database should also implement the optional `findRecordsByName(workspaceId, names)`: every record, archived included, whose title or an alias equals one of the names once both are written as `memoryNameKey` writes them (NFC, single spaces, trimmed, lower case). It may return extra records but must not miss any.

A backend must store `aliases` (absent or `[]` when there are none), the seven record types and the six link types. One that checks types in the database needs those checks widened before it runs this version, or saving a body with a wikilink fails.

Knowledge Hubs need four more backend methods: `getHub`, `upsertHub`, `deleteHub` and `listHubs`, over one row per workspace and record. They are optional as a group, so a backend written before them keeps working: it has no hubs and refuses hub writes until it implements them. The conformance suite checks them by default; pass `hubs: false` to skip those tests for a backend that has none yet.

Files need eight more, also optional as a group: `getFile`, `getFileByHash`, `insertFile`, `setFileArchive`, `findFiles`, `insertFileCitation`, `updateFileCitation` and `listFileCitations`. `fileMatches` and `compareFiles` are the reference for what `findFiles` returns. A backend without them refuses File calls, and passes `files: false` to the conformance suite. External Files need one more, `getExternalFileByUrl`, and rows whose `sha256` and `sizeBytes` are null; store what `externalFileUrlKey` returns and keep it unique per workspace. A backend that has only the eight refuses `linkFile` and passes `externalFiles: false`. `LocalMemoryStore` also needs `blobs` to add or read content.

Check a backend with the conformance suite. It tests every storage method, rollback and workspace isolation, checks that any optional queries give the same answers as the engine's own, then runs the engine over the backend end to end. It needs only `describe` and `it` from your test framework:

```ts
import { describe, it } from 'vitest';
import { runMemoryBackendConformance } from '@unisoul-ai/memory/conformance';

runMemoryBackendConformance({ name: 'my backend', describe, it, make: () => new MyBackend() });
```

If your database checks foreign keys, pass `newWorkspace` and `newAgent` to create those rows; each test uses its own workspaces, so tests can share one database.

## Agent tools

`memoryToolDefinitions()` returns the `memory` (read) and `memory_write` tool definitions in MCP shape, and `callMemoryTool()` answers a call against any `MemoryStore`. Neither depends on a transport, so any MCP server can expose them:

```ts
import { callMemoryTool, memoryToolDefinitions, SqliteMemoryStore } from '@unisoul-ai/memory';

const store = new SqliteMemoryStore();
const tools = memoryToolDefinitions(); // [{ name: 'memory', ... }, { name: 'memory_write', ... }]

const result = await callMemoryTool(
  store,
  'read',
  { action: 'search', query: 'launch' },
  {
    actor: { name: 'Claude Code', client: 'claude-code' },
  },
);
if (result.ok) {
  console.log(result.payload.items);
} else {
  console.error(result.error.code, result.error.message);
}
```

| Tool           | Actions                                                                                                                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory`       | `search`, `get`, `history`, `sprints`, `sprint`, `board`, `assignees`, `hubs`, `hub_index`, `backlinks`, `neighbours`, `graph`, `path`, `lint`                                                                                         |
| `memory_write` | `create`, `update`, `archive`, `unarchive`, `link`, `unlink`, `sprint_create`, `sprint_update`, `sprint_start`, `sprint_assign`, `sprint_complete`, `sprint_archive`, `sprint_merge`, `add_company_hub`, `remove_company_hub`, `batch` |

With `files: true` in both `memoryToolDefinitions` and `callMemoryTool`, the tools also have the [File actions](#file-actions). Set it only when the store supports Files.

Arguments are snake_case (`project_id`, `expected_revision`, ...). Each action rejects arguments that belong to another action and says which action takes them, and a call missing required arguments gets one error naming all of them. Pass `prefix` to `memoryToolDefinitions` and `names` to `callMemoryTool` to namespace the tool names.

Required arguments per write action (`MEMORY_WRITE_REQUIRED_ARGS`; the tool description lists them too):

| Action                 | Required                                                                   |
| ---------------------- | -------------------------------------------------------------------------- |
| `create`               | `type`, `title`                                                            |
| `update`               | `id`, `expected_revision`, `reason`                                        |
| `archive`, `unarchive` | `id`, `reason`                                                             |
| `link`                 | `from_id`, `to_id`, `link_type`                                            |
| `unlink`               | `from_id`, `to_id`, `link_type`, `reason`                                  |
| `sprint_create`        | `name` (no `project_id`: a workspace sprint)                               |
| `sprint_update`        | `sprint_id`, `expected_revision`, `reason`, `patch`                        |
| `sprint_start`         | `sprint_id`                                                                |
| `sprint_assign`        | `task_ids`                                                                 |
| `sprint_complete`      | `sprint_id`, `reason` (not with `dry_run: true`)                           |
| `sprint_archive`       | `sprint_id`, `reason`                                                      |
| `sprint_merge`         | `source_sprint_ids`, `target_sprint_id`                                    |
| `add_company_hub`      | `id` (optional `slug`, `display_order`)                                    |
| `remove_company_hub`   | `id`                                                                       |
| `batch`                | `operations` (each `{ action, client_ref?, ...its arguments }`), `atomic`? |

`reason` is optional for `link`, `sprint_create`, `sprint_start`, `sprint_assign` and `sprint_merge`; the stored reason is then the action name.

New arguments: `aliases` on create and in an update's `patch`; `key` (projects), `assignee` and `body_format` (`markdown` or `notion`) on create and update; `assignee_id`, `assigned_to_me`, `sort: priority`, `priority: none`, `hub` (`exclude` or `only`) and `space` (`knowledge` or `project`) on search; `scope` (`workspace` or `all`) and `status` (including `current`, `next`, `future`, `done`) on `sprints`; `sprint_id`, `sprint` and `project_id` on `board`. Every record in a response carries `number` and `ref` (projects also `key`, tasks also `priority` and `assignee`), and `url` when `webBaseUrl` is set; sprints carry `label`, `scope` and `merged_into_sprint_id`.

### File actions

| Tool           | Action           | Arguments                                                                                                                                                       |
| -------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory`       | `files`          | `query?`, `tag?`, `mime_type?`, `storage_kind?`, `host_provider?`, `include_archived?`, `limit?`, `cursor?`                                                     |
| `memory`       | `file`           | `file_id`                                                                                                                                                       |
| `memory`       | `file_content`   | `file_id`, `offset?`, `max_chars?` (default 20,000)                                                                                                             |
| `memory`       | `file_citations` | `file_id`, `include_archived?`                                                                                                                                  |
| `memory`       | `record_files`   | `id` (the record)                                                                                                                                               |
| `memory_write` | `add_file`       | `filename`, `mime_type`, `content` (text) or `content_base64`, `title?`, `summary?`, `source_url?`, `host_provider?`, `host_location?`, `external_id?`, `tags?` |
| `memory_write` | `link_file`      | `filename`, `source_url` or `host_location` or both, `mime_type?`, `host_provider?`, `external_id?`, `title?`, `summary?`, `tags?`                              |
| `memory_write` | `archive_file`   | `file_id`, `reason`                                                                                                                                             |
| `memory_write` | `unarchive_file` | `file_id`                                                                                                                                                       |
| `memory_write` | `cite_file`      | `id` (the record), `file_id`, `reason?`                                                                                                                         |
| `memory_write` | `uncite_file`    | `id`, `file_id`, `reason`                                                                                                                                       |

`add_file` without content, but with `source_url` or `host_location`, does the same as `link_file`. For an external File, `file_content` returns `content_available: false` with `source_url`, `host_provider`, `host_location`, `external_id` and a `message` instead of `text`.

For an uploaded File, `file_content` returns:

| File                                                                                    | Result                                                                                                                                       |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Text, Markdown, CSV, JSON, XML, YAML, SVG                                               | `text`, `offset`, `total_chars`, `next_offset`, `lossy`                                                                                      |
| PNG, JPEG, WebP, GIF or AVIF, up to 5 MiB (`WORKSPACE_FILE_LIMITS.inlineImageBytesMax`) | `content_available: true`, and the image in the result's `images`                                                                            |
| Video, audio, PDF, a larger image or any other type                                     | `content_available: false`, a `message`, and what `resolveFileAccess` gives: `download_url` and `expires_at`, or `local_path` and `file_uri` |
| Anything but text, when the File is archived                                            | `content_available: false` and a `message`. No image and no link                                                                             |

They do not run inside `batch`.

### Serving Files

`callMemoryTool` keeps an image out of `payload`. `memoryToolContent` builds the MCP `content` array, with the payload as text and then the image:

```ts
const result = await callMemoryTool(store, 'read', args, {
  workspaceId,
  files: true,
  resolveFileAccess: (file) => {
    const { token, expiresAt } = signFileAccessToken({
      secret: process.env.FILE_TOKEN_SECRET ?? '', // throws when it is empty
      workspaceId: file.workspaceId,
      fileId: file.id,
    });
    const downloadUrl = `https://files.example.com/files/${file.id}?token=${token}`;
    return { kind: 'url', downloadUrl, expiresAt };
  },
});
if (result.ok) return { content: memoryToolContent(result) };
```

- `signFileAccessToken` and `verifyFileAccessToken` make a token that reads one File. It is bound to an audience, a workspace, a File and an expiry: 5 minutes by default, 10 at most. **Never log a token or a URL that has one.** Verifying does not look the File up, so refuse one that was archived since.
- `isInlineFileType` says which types may be sent with `Content-Disposition: inline`: the images above, common video and audio, PDF and plain text. Send everything else, SVG and HTML included, as a download, and always send `X-Content-Type-Options: nosniff`. `isInlineImageType`, `isInlineVideoType`, `isInlineAudioType` and `isInlineMediaType` are narrower.
- `parseByteRange(header, totalSize)` reads a `Range` header, which players need for seeking. `ok` is a 206, `unsatisfiable` a 416, both with their `contentRange`; `none` is a 200 with all the bytes.

### Graph and lint actions

| Action       | Arguments                                                                                                        | Returns                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `backlinks`  | `id`, `link_types?`, `include_archived?`, `include_removed?`                                                     | `record`, `total`, `backlinks` (one entry per `link_type` with `label`, `count` and `links`) |
| `neighbours` | `id`, `depth?` (1 to 3), `link_types?`, `types?`, `limit?`, `include_archived?`, `include_removed?`              | `record`, `neighbours` (each with its `depth`), `truncated`                                  |
| `graph`      | the same as `neighbours`                                                                                         | `root_id`, `nodes`, `edges` (`{ id, from, to, link_type, reason }`), `truncated`             |
| `path`       | `from_id`, `to_id`, `depth?` (1 to 4), `link_types?`, `include_archived?`                                        | `found`, `length`, `nodes`, `edges`                                                          |
| `lint`       | `id?` (a hub or other record: only it and what it links to), `stale_days?` (default 180), `limit?` (default 200) | `summary`, `checked`, `total`, `counts` by kind, `findings`, `truncated`                     |

Records in these results are `{ id, ref, type, title, status, archived, is_company_hub, space, url }`; `url` is `null` without `webBaseUrl`. A `mentions` backlink adds `mention: { line, text }`. Writes with unresolved wikilinks add `unresolved_links`.

A lint finding is `{ kind, severity, record, detail, link?, file?, related? }`, most serious first. `record` is the one to fix. Archived records are not checked.

| Kind                | Severity           | Found when                                                                                                                                                                     |
| ------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `superseded_active` | `error`, `warning` | Error: a decision that is no longer only proposed `supersedes` this one, whose status is not `superseded`. Warning: a Knowledge page tagged `superseded` that is still active. |
| `superseded_linked` | `warning`          | A Knowledge page is `related_to` or mentions a superseded decision, and is not linked to the one that replaced it.                                                             |
| `broken_link`       | `warning`          | A wikilink in any record names nothing, or several records (`link.reason`).                                                                                                    |
| `broken_citation`   | `warning`          | A record cites a File that is archived (`file`).                                                                                                                               |
| `orphan_page`       | `warning`          | A Knowledge page, other than a hub, has no link to or from any record that is not archived.                                                                                    |
| `empty_page`        | `warning`          | A Knowledge page has no body. A person or source with a field set is not empty.                                                                                                |
| `stale_page`        | `info`             | A Knowledge page has not been updated for `stale_days`. Superseded decisions are left out.                                                                                     |

### Knowledge Hubs

`memory_write` with `action: 'add_company_hub'` makes a record a Knowledge Hub (`id`, and optionally `slug` and `display_order`); calling it again on a hub changes its slug or order. `remove_company_hub` takes `id`. Both work inside `batch`, and neither takes a `reason`. `memory` with `action: 'hubs'` lists the hubs and the active work (`active_projects`, `current_sprints`), search items carry `is_company_hub`, and `get` returns `is_company_hub` (with `company_hub`: slug, order and when it was added, when it is one).

`memory` with `action: 'hub_index'` and a hub's `id` (optionally `include_archived` and `markdown`) returns the hub's topic index:

```jsonc
{
  "action": "hub_index",
  "hub": { "id", "ref", "type", "title", "slug", "excerpt", "url", "updated_at", "archived", "links", "company_hub" },
  "totals": { "pages": 3, "topics": 2, "untagged": 1, "other_linked": 2 },
  // Each page once in full, under its type. Pages are sorted by title.
  "by_type": [{ "type": "note", "count": 2, "pages": [{
    "id", "ref", "type", "title", "status", "tags", "excerpt", "url", "updated_at", "archived", "is_company_hub",
    "links": { "inbound": 2, "outbound": 2, "total": 2 }
  }] }],
  // The same pages by tag, short; untagged pages last, with topic null.
  "by_topic": [{ "topic": "brand", "count": 2, "pages": [{ "id", "ref", "type", "title" }] }],
  "updated_at": "2026-12-01T00:00:00.000Z", // newest page, or null
  "truncated": false,
  "markdown": "# Company\n..." // only with markdown: true
}
```

`related_to` links have no direction, so they count as both `inbound` and `outbound` and once in `total`. `hubIndexView(index, { markdown? })` builds the same payload for other servers.

Servers get the same summary from `listKnowledgeHubs(store, options?)`, for example to put it in a whoami result:

```ts
import { listKnowledgeHubs, workspaceContextMarkdown } from '@unisoul-ai/memory';

const { company_hubs, company_hub, hint } = await listKnowledgeHubs(store, { workspaceId });
```

`company_hubs` lists every hub in display order as `{ ref, id, title, slug?, excerpt, url, links }`: `excerpt` is the start of the body as plain text (about 400 characters), `url` is `null` without `webBaseUrl`, and `links` holds up to 15 directly linked records as `{ ref, type, title }` (`links_truncated: true` when there are more; archived records are left out). `company_hub` is the first hub or `null`, for callers that read one. `hint` is only present when there are no hubs and says how to add one. The summary carries no Agent or user ids.

`listActiveWork(store, scope?)` returns the rest of a session's first read: `active_projects` (up to 10, newest-updated first, as `{ ref, key, title, status }`) and `current_sprints` (up to 5 active sprints, workspace sprints first, as `{ id, name, slug, project, ends_on }`).

`workspaceContextMarkdown(store, options?)` returns it all as one Markdown document, for a server to serve as the resource `WORKSPACE_CONTEXT_URI` (`unisoul://workspace/context`, `text/markdown`): how to use the workspace, the hubs, the active work and what to write back. With one hub it includes the hub's full body; with several it gives each hub's excerpt and the call that reads the rest; with none it explains `add_company_hub`. The document is at most 6 KB (`maxBytes`); hub text is shortened to fit. Pass `readTool` and `writeTool` when your server prefixes its tool names.

When `memory_write` creates a decision or note that no hub links to, in a workspace that has hubs, the result carries one `hint` suggesting the link. A batch gets at most one.

### Agent guidance

The rules Agents get (what belongs in Unisoul, when to read Knowledge, when to update Projects, what to write back) are built in one place, so server instructions, the context document, tool descriptions and the `unisoul schema` block say the same thing:

```ts
import { HOSTED_AGENT_GUIDANCE, agentFullRules, agentLeadBlock } from '@unisoul-ai/memory';

const instructions = [agentLeadBlock(HOSTED_AGENT_GUIDANCE), agentFullRules(HOSTED_AGENT_GUIDANCE)];
```

`agentLeadBlock` (at most 512 characters) goes first. `agentCompactLead` (at most 325) is for hosts that keep only the first 512 characters. `agentSchemaMarkdown` is the block for `AGENTS.md`. Each takes `{ readTool, writeTool, whoamiTool?, contextUri, pillars }` and defaults to the local tool names; `pillars.wikiPages` and `pillars.files` add the text for those pillars. Set `files` on a server that offers the File actions.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
