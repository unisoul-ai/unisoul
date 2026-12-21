# @unisoul-ai/views

Generic views for Unisoul memory, made to be served as MCP Apps. This first version holds the data contract for a read-only sprint board, `SprintView` v1, and a pure mapper that builds it from a sprint board. The board component and the View bundle come later.

Not on npm yet: the package is private until its first release. ESM only. Licensed under Apache-2.0.

Why views live in this repo: [ADR 0001](../../docs/decisions/0001-generic-mcp-apps-views.md).

## SprintView v1

Plain JSON, so it can travel as an MCP tool result. The TypeScript type is `SprintView`; the JSON Schema is [`schema/sprint-view.v1.json`](schema/sprint-view.v1.json), also exported as `SPRINT_VIEW_V1_SCHEMA`.

| Field           | Type                                                    | Notes                                                                                 |
| --------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`                                                     |                                                                                       |
| `asOf`          | ISO 8601 timestamp                                      | When the board was read.                                                              |
| `sprint`        | object or `null`                                        | `id`, `name`, `label`, `status`, `startsOn`, `endsOn`, `goal`. `null` with no sprint. |
| `project`       | object or `null`                                        | `id`, `ref`, `title` of the project the board is filtered to.                         |
| `columns`       | array of six                                            | One per status, in board order: `status`, `label`, `count`, `tasks`.                  |
| `totals`        | `{ all, byStatus }`                                     | Counts for the whole sprint.                                                          |
| `truncated`     | boolean                                                 | True when the sprint has more tasks than the board carries.                           |
| `limit`         | number or `null`                                        | The most tasks the board carries, when the host says.                                 |
| `emptyReason`   | `no_active_sprint`, `sprint_empty`, `not_found`, `null` | Why there is nothing to show.                                                         |

- `sprint.label` is `current`, `next`, `future` or `done`. `sprint.status` is `planned`, `active` or `completed`.
- The six statuses and their labels: `not_started` (Not started), `in_progress` (In progress), `waiting` (Waiting), `on_hold` (On hold), `done` (Done), `archived` (Archived). They are the task statuses of `@unisoul-ai/memory`, in the same order.
- A task carries `id`, `ref`, `title`, `status`, `priority` (`urgent`, `high`, `medium`, `low` or `null`), `assignee` (`{ name }` or `null`), `area`, `project` (`{ ref, title }` or `null`) and `url`. A project's `ref` is the project record's own ref (`#12`); a task's `ref` carries the project key (`DEV-12`). Nothing else: no body, tags, ids of people or workspace ids.
- A column's `count` and `totals` cover the whole sprint. `tasks` can hold fewer: the list is cut at the host's limit (`truncated`), and a board filtered to one project shows only that project's tasks. Render `count`, not `tasks.length`.

## Mapper

```ts
import { SqliteMemoryStore, MEMORY_SPRINT_LIMITS, isMemoryError } from '@unisoul-ai/memory';
import { toSprintView } from '@unisoul-ai/views';

const memory = new SqliteMemoryStore();
try {
  const board = await memory.getBoard({ sprint: 'active' });
  return toSprintView(board, { limit: MEMORY_SPRINT_LIMITS.sprintTasksMax });
} catch (error) {
  if (isMemoryError(error) && error.code === 'not_found') {
    return toSprintView(null, { missing: 'no_active_sprint' });
  }
  throw error;
}
```

`toSprintView(board, options)` takes a board or `null`.

- **`board`** is structural (`SprintBoardInput`): a `sprint` with `counts: { total, byStatus }`, `columns` of `{ status, tasks }` and `tasksTruncated`. A `MemoryBoard` from `@unisoul-ai/memory` fits as it is, and any host can build the same shape. The package does not depend on a store.
- **`null`** means there is no sprint to show. `options.missing` says why: `no_active_sprint` (the default) or `not_found`. The view then has `sprint: null`, six empty columns and zero totals.
- **Options:** `project` (the project the board is filtered to), `asOf` (a `Date` or ISO string; default now), `limit`, and `label` (overrides the sprint's own label).

What it does:

- Counts come from `sprint.counts`, never from the task list.
- The view always has the six statuses in board order, whatever order the input columns are in. A column with any other status is left out.
- A sprint with no tasks gets `emptyReason: 'sprint_empty'`.
- The label is the sprint's own (`Current`, `Next`, `Future` or `Done`, any case), else it follows the status: active is `current`, completed is `done`, and a planned sprint with no label is `future`.
- It copies only the fields in the contract and does not change its input. Pass `asOf` and the result depends on the input alone.
- It throws a `TypeError` for a sprint status other than planned, active or completed, and for an `asOf` that is not a date.
