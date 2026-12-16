# @unisoul-ai/memory

Shared memory for Agents: projects, tasks, notes and decisions that every Agent on a machine can read and write. Every change is a revision with who made it and why, nothing is ever deleted, and two Agents editing the same record cannot overwrite each other. Runs locally in one SQLite file, with no Unisoul account.

## Install

```sh
npm install @unisoul-ai/memory
```

Node.js 22.16 or later (it uses the built-in `node:sqlite`). ESM only. Licensed under Apache-2.0.

Most people use memory through the [local MCP server](../mcp-local) (`memory` and `memory_write` tools) or the [CLI](../cli) (`unisoul memory ...`). Both use the same database, `~/.unisoul/memory.db` by default.

## What it stores

| Type       | Statuses                                                                         | Fields                                                                                     |
| ---------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `project`  | `planned` (default), `active`, `paused`, `done`, `archived`                      | none                                                                                       |
| `task`     | `not_started` (default), `in_progress`, `waiting`, `on_hold`, `done`, `archived` | `priority` (`urgent`, `high`, `medium` default, `low`), `area`, `assignee`, `due`, `order` |
| `note`     | `active`                                                                         | none                                                                                       |
| `decision` | `proposed` (default), `accepted`, `superseded`                                   | `decided_on`                                                                               |

Every record has a title (1 to 200 characters), a Markdown body (up to 100,000 characters), up to 20 lower-case tags and a revision number.

- **Revisions.** Every create, update, archive and unarchive writes a revision with a snapshot of the record, a SHA-256 of the snapshot, the actor, the client and the reason. Updates need the revision you last read (`expectedRevision`) and a reason; a stale revision fails with `revision_conflict` and returns the current record.
- **Archive, never delete.** Archiving hides a record from search and blocks edits. `archived` is set by archiving, never by an update, and unarchive restores the status the record had before.
- **Links.** `contains` (a project contains tasks, notes and decisions; one parent each, `replaceParent` moves a record), `depends_on` (task to task, cycles refused) and `related_to` (any two records, stored once, shown from both ends). Unlinking keeps the link row with who removed it and why.
- **Sprints.** A project's tasks can be grouped into sprints: `planned`, then `active` (one per project), then `completed`. Completing a sprint moves unfinished tasks to the backlog or the next sprint without changing their status. Completed sprints are read-only; only planned sprints can be archived.
- **Search.** Full-text search over title and body (SQLite FTS5 with stemming; title matches rank higher). Quoted phrases, `or` and `-word` work. Without a query, search lists records newest-updated first, or by `fields.order` inside a project. Filters: type, status, priority, tag, project, assignee, area, `updatedSince`, sprint.
- **No secrets.** Writes whose title, body or tags look like a secret or credential are refused with `secret_detected` (the check from `@unisoul-ai/knowledge`).

## Store API

```ts
import { SqliteMemoryStore } from '@unisoul-ai/memory';

const memory = new SqliteMemoryStore({
  // path: './memory.db',                      default: $UNISOUL_MEMORY_DB, else ~/.unisoul/memory.db
  defaultActor: { name: 'Release bot', client: 'release-bot' },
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
const history = await memory.getHistory(task.id);
await memory.close();
```

`InMemoryMemoryStore` has the same behaviour without a file, for tests.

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
    projectId: string,
    options?: { includeArchived?: boolean },
    scope?: MemoryScope,
  ): Promise<MemorySprintWithCounts[]>;
  getSprint(ref: MemorySprintRefInput, scope?: MemoryScope): Promise<MemorySprintDetail>;
  previewSprintCompletion(
    sprintId: string,
    scope?: MemoryScope,
  ): Promise<MemorySprintCompletionPreview>;
  createSprint(input: MemorySprintCreateInput, context?: MemoryWriteContext): Promise<MemorySprint>;
  updateSprint(input: MemorySprintUpdateInput, context?: MemoryWriteContext): Promise<MemorySprint>;
  startSprint(
    input: { sprintId: string; reason: string },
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
  close(): Promise<void>;
}
```

`scope.workspaceId` and `context.actor` are optional. Local stores have one implicit workspace (`LOCAL_WORKSPACE_ID`) and a default actor (`{ name: 'Agent' }`); a multi-workspace store passes the workspace on every call, and an id from another workspace reads exactly like a missing one.

Expected failures throw `MemoryError` with a stable `code`: `validation_failed`, `secret_detected`, `not_found`, `revision_conflict`, `record_archived`, `link_rule_violation`, `parent_conflict`, `cycle_detected`, `sprint_active_conflict`, `sprint_completed` or `sprint_rule_violation`. `details.field` names the bad argument when there is one.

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

| Tool           | Actions                                                                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `memory`       | `search`, `get`, `history`, `sprints`, `sprint`                                                                                                                      |
| `memory_write` | `create`, `update`, `archive`, `unarchive`, `link`, `unlink`, `sprint_create`, `sprint_update`, `sprint_start`, `sprint_assign`, `sprint_complete`, `sprint_archive` |

Arguments are snake_case (`project_id`, `expected_revision`, ...). Each action rejects arguments that belong to another action and says which action takes them. Pass `prefix` to `memoryToolDefinitions` and `names` to `callMemoryTool` to namespace the tool names.

## Licence

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
