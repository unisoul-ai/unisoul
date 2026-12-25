# @unisoul-ai/views

Generic views for Unisoul memory, for MCP Apps chat hosts and web pages. The first is a read-only sprint board, in four parts:

- `SprintView` v1, the data contract (TypeScript types and a JSON Schema),
- `toSprintView`, a pure mapper that builds it from a sprint board,
- `SprintBoard`, a React component that renders it,
- the sprint board View: the component bundled into one self-contained HTML file an MCP server can serve at `ui://unisoul/sprint-board-v1.html`.

The board is built from shared [visual tokens](#visual-tokens) and [primitives](#primitives), which a web page can use directly through the [web host adapter](#web-host-adapter).

Serving the View from the local MCP server (`resources/read` and a `sprint_view` tool) comes next and is not in this package.

Not on npm yet: the package is private until its first release. ESM only. Licensed under Apache-2.0.

Why views live in this repo: [ADR 0001](../../docs/decisions/0001-generic-mcp-apps-views.md).

## Exports

| Import                         | What it holds                                                                                                                                                  | Needs React |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `@unisoul-ai/views`            | The `SprintView` v1 contract, `toSprintView`, `isSprintView`, `SPRINT_VIEW_V1_SCHEMA` and the View resource.                                                   | No          |
| `@unisoul-ai/views/react`      | `SprintBoard`, the primitives, `WebViewHost`, `ViewHostProvider`, `useViewHost`, `ViewLink`, and the stylesheet as a string (`VIEWS_CSS`, `SPRINT_BOARD_CSS`). | Yes         |
| `@unisoul-ai/views/tokens`     | `USB_TOKENS`, `usbTokenStyle`, `usbTokensCss` and the `UsbTokenName` and `UsbTokenOverrides` types.                                                            | No          |
| `@unisoul-ai/views/fixtures`   | `SPRINT_VIEW_V1_FIXTURES`: example boards for tests, docs and previews.                                                                                        | No          |
| `@unisoul-ai/views/styles.css` | The whole stylesheet: tokens, primitives and the sprint board.                                                                                                 | No          |
| `@unisoul-ai/views/tokens.css` | The tokens alone. `styles.css` already has them.                                                                                                               | No          |

`@unisoul-ai/views/schema/sprint-view.v1.json` is the JSON Schema.

The source keeps three layers apart:

- **Data:** `contract.ts`, `schema.ts`, `mapper.ts`, `validate.ts` and `fixtures.ts`. No React and no CSS.
- **Presentation:** `tokens.ts`, `primitives/`, `styles/` and `board/`. It takes data as props and reads what the host gives it from `useViewHost()`. It never knows which host it is in.
- **Host adapters:** `adapters/mcp-app/` (the chat View) and `adapters/web/` (`WebViewHost`). Each one fills in the same `ViewHost`: theme, token values, locale, time zone and what a link click does.

## SprintView v1

Plain JSON, so it can travel as an MCP tool result. The TypeScript type is `SprintView`; the JSON Schema is [`schema/sprint-view.v1.json`](schema/sprint-view.v1.json), also exported as `SPRINT_VIEW_V1_SCHEMA`.

| Field           | Type                                                    | Notes                                                                                                                           |
| --------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | `1`                                                     |                                                                                                                                 |
| `asOf`          | ISO 8601 timestamp                                      | When the board was read.                                                                                                        |
| `sprint`        | object or `null`                                        | `id`, `name`, `label`, `status`, `startsOn`, `endsOn`, `goal`. `null` with no sprint.                                           |
| `project`       | object or `null`                                        | `id`, `ref`, `title` of the project the board is filtered to.                                                                   |
| `columns`       | array of 1 to 24                                        | One per status, in board order: `status`, `label`, `count`, `tasks`, and for a status a project defines, `category` and `tone`. |
| `totals`        | `{ all, byStatus }`                                     | Counts for the whole sprint.                                                                                                    |
| `truncated`     | boolean                                                 | True when the sprint has more tasks than the board carries.                                                                     |
| `limit`         | number or `null`                                        | The most tasks the board carries, when the host says.                                                                           |
| `emptyReason`   | `no_active_sprint`, `sprint_empty`, `not_found`, `null` | Why there is nothing to show.                                                                                                   |

- `sprint.label` is `current`, `next`, `future` or `done`. `sprint.status` is `planned`, `active` or `completed`.
- The six default statuses and their labels: `not_started` (Not started), `in_progress` (In progress), `waiting` (Waiting), `on_hold` (On hold), `done` (Done), `archived` (Archived). They are the default task statuses of `@unisoul-ai/memory`, in the same order. A project can define others, with any label, a `category` (`todo`, `active`, `waiting` or `done`) and an optional `tone`. A default column has no `category` or `tone`, so a default board is the same as before projects could define statuses.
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

- **`board`** is structural (`SprintBoardInput`): a `sprint` with `counts: { total, byStatus }`, `columns` of `{ status, tasks, label?, category?, tone? }` and `tasksTruncated`. A `MemoryBoard` from `@unisoul-ai/memory` fits as it is, and any host can build the same shape. The package does not depend on a store.
- **`null`** means there is no sprint to show. `options.missing` says why: `no_active_sprint` (the default) or `not_found`. The view then has `sprint: null`, six empty columns and zero totals.
- **Options:** `project` (the project the board is filtered to), `asOf` (a `Date` or ISO string; default now), `limit`, and `label` (overrides the sprint's own label).

What it does:

- Counts come from `sprint.counts`, never from the task list.
- Columns with labels, as a `MemoryBoard` has, keep the order they come in. Without labels, the view has the six default statuses in board order, whatever order the input is in, then any others, then `archived`.
- No task is dropped. Past 24 columns, empty ones go first, then the last ones share an `Other` column, where each task keeps its own status.
- A sprint with no tasks gets `emptyReason: 'sprint_empty'`.
- The label is the sprint's own (`Current`, `Next`, `Future` or `Done`, any case), else it follows the status: active is `current`, completed is `done`, and a planned sprint with no label is `future`.
- It copies only the fields in the contract and does not change its input. Pass `asOf` and the result depends on the input alone.
- It throws a `TypeError` for a sprint status other than planned, active or completed, and for an `asOf` that is not a date.

`isSprintView(value)` is a structural check that a value is a `SprintView` v1. Use it on data that crossed a process boundary, such as a tool result. The View uses it before it renders anything.

### Fixtures

`SPRINT_VIEW_V1_FIXTURES` has a board for each thing a view can show: `full`, `truncated` (also filtered to one project), `sprintEmpty`, `noActiveSprint` and `notFound`. They were all read at `SPRINT_VIEW_V1_FIXTURE_AS_OF`; pass that as `now` to show a fresh board.

```tsx
import { SPRINT_VIEW_V1_FIXTURES, SPRINT_VIEW_V1_FIXTURE_AS_OF } from '@unisoul-ai/views/fixtures';

<SprintBoard view={SPRINT_VIEW_V1_FIXTURES.full} now={new Date(SPRINT_VIEW_V1_FIXTURE_AS_OF)} />;
```

## Sprint board component

```tsx
import { SprintBoard, SPRINT_BOARD_CSS } from '@unisoul-ai/views/react';

<>
  <style>{SPRINT_BOARD_CSS}</style>
  <SprintBoard view={view} onRefresh={reload} />
</>;
```

`SprintBoard` is a React component (React 18 or 19, an optional peer dependency) with no other dependency: no Next.js, no Tailwind, and no network requests. It is read-only. The only control it can show is a Refresh button.

It renders:

- the sprint header: name, label (Current, Next, Future or Done), dates and goal, and the project when the board is filtered to one;
- the number of tasks in the sprint and when the board was read (`asOf`);
- the view's columns in board order, each with its label and its `count` for the whole sprint, never `tasks.length`. A column that lists fewer tasks than its count says so (`Showing 2 of 20`);
- a card for each task: ref, title (a link when the task has an `http` or `https` `url`), priority, assignee, area and project.

States:

| State     | When                                                                           | What shows                                                            |
| --------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Loading   | `view` is `null` and there is no `error`                                       | A loading status.                                                     |
| Error     | `view` is `null` and `error` is set                                            | The error on its own.                                                 |
| Empty     | `emptyReason` is `no_active_sprint`, `sprint_empty` or `not_found`             | A message in place of the columns. An empty sprint keeps its header.  |
| Truncated | `truncated` is true                                                            | A notice with how many tasks are listed out of the sprint's total.    |
| Stale     | The board was read more than five minutes ago, or `error` is set with a `view` | A notice with the board's age. A failed refresh keeps the last board. |

Props:

| Prop           | Type                   | Notes                                                                                    |
| -------------- | ---------------------- | ---------------------------------------------------------------------------------------- |
| `view`         | `SprintView` or `null` | The board. `null` while it loads or when it could not be read.                           |
| `error`        | string                 | What went wrong, in words a person can read.                                             |
| `onRefresh`    | function               | Shows the Refresh button and is called when it is pressed.                               |
| `refreshing`   | boolean                | Disables the button and marks the board busy.                                            |
| `onOpenLink`   | `(url) => void`        | Called with a task link instead of following it. Default: the host's link handling.      |
| `now`          | `Date` or number       | The time staleness is measured from. Default: now.                                       |
| `staleAfterMs` | number or `null`       | Default `SPRINT_BOARD_STALE_AFTER_MS` (five minutes). `null` turns the stale notice off. |
| `theme`        | `light` or `dark`      | Default: the host's, else the reader's system setting.                                   |
| `locale`       | BCP 47 string          | For dates and numbers. Default: the host's.                                              |
| `timeZone`     | IANA time zone         | For the `asOf` time. Default: the host's.                                                |
| `headingLevel` | 1 to 5                 | Level of the board title. Column headings are one below. Default 2.                      |

Styling is plain CSS that reads the shared [visual tokens](#visual-tokens).

Accessibility: the board is a labelled region, each column is a region with its own heading, and counts, priorities and card details have text for screen readers. Errors are alerts; the stale, truncated and loading notices are statuses. Links, the Refresh button and the column strip take keyboard focus with a visible focus ring. Columns sit side by side and scroll sideways when they do not fit; in a container narrower than 40rem they stack in board order. The tests run [axe](https://github.com/dequelabs/axe-core) on every state.

## Visual tokens

Every colour, font, space and radius is a `--usb-*` custom property, defined once in [`src/tokens.ts`](src/tokens.ts). The build writes the token stylesheet from that list.

| Group      | Tokens                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typography | `--usb-font`, `--usb-font-mono`, `--usb-text-size`, `--usb-small-size`, `--usb-title-size`, `--usb-line-height`, `--usb-weight-medium`, `--usb-weight-strong` |
| Surfaces   | `--usb-bg`, `--usb-surface`, `--usb-card`, `--usb-shadow`                                                                                                     |
| Colours    | `--usb-text`, `--usb-muted`, `--usb-link`, `--usb-accent`                                                                                                     |
| Borders    | `--usb-border`, `--usb-ring`                                                                                                                                  |
| Spacing    | `--usb-space-xs`, `-sm`, `-md`, `-lg`, `-xl`, `--usb-gap`, `--usb-column-width`                                                                               |
| Radii      | `--usb-radius`, `--usb-radius-small`, `--usb-radius-full`                                                                                                     |
| Semantic   | `--usb-info-bg` and `--usb-info-text`, and the same pair for `success`, `warning` and `danger`                                                                |
| Status     | `--usb-status-not-started`, `-in-progress`, `-waiting`, `-on-hold`, `-done`, `-archived`                                                                      |
| Priority   | `--usb-priority-urgent`, `-high`, `-medium`, `-low`                                                                                                           |

A token takes the first of these that is set:

1. the page's own value for the token,
2. the matching MCP Apps host style variable (`--color-background-primary`, `--font-sans`, `--border-radius-md` and so on), for tokens that have one,
3. the built-in light or dark value.

A page sets its own values with the `tokens` prop of `WebViewHost`, or in CSS on `.usb`:

```css
.usb {
  --usb-bg: var(--paper);
  --usb-text: var(--ink);
}
```

Set them on `.usb`, not on `:root`: the stylesheet gives `.usb` a value for every token, so an inherited one is not seen. The token selectors have no specificity, so this rule wins in any order, in light and dark, as long as it is not inside a cascade layer (`@layer`). Nothing here needs Tailwind, and nothing is downloaded.

## Primitives

Small, read-only React components on the shared tokens. They must sit inside an element with the class `usb`, which `WebViewHost` provides.

| Component                                  | What it shows                                                                                                                |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `StatusBadge`                              | A task status: a coloured dot and its label.                                                                                 |
| `PriorityLabel`                            | A task priority: a coloured dot and its label.                                                                               |
| `Badge`                                    | A small label with a `tone`: `neutral`, `info`, `success`, `warning` or `danger`.                                            |
| `Card`                                     | A reference line, a title and a line of named details. `as` picks the element (`div`, `li` or `article`).                    |
| `Table`                                    | Rows under typed `columns`, with a required `caption`. It scrolls sideways when it does not fit.                             |
| `Progress`                                 | `3 of 8`, with a bar or, with `variant="counts"`, without one.                                                               |
| `EmptyState`, `ErrorState`, `LoadingState` | A title, a sentence and an optional `action`. An error is an alert and loading is a status; an empty state is not announced. |
| `ViewLink`                                 | A link that opens the way the host wants. Only absolute `http` and `https` urls become links; anything else is text.         |

Colour never carries meaning alone: every status, priority and tone has text. The tests run axe on each primitive and check the contrast of the built-in colours.

## Web host adapter

`WebViewHost` lets a web page show the board and the primitives directly, with its own theme and router:

```tsx
'use client';

import '@unisoul-ai/views/styles.css';
import { Progress, SprintBoard, WebViewHost } from '@unisoul-ai/views/react';

const TOKENS = { '--usb-bg': 'var(--paper)', '--usb-text': 'var(--ink)' } as const;

<WebViewHost theme="light" tokens={TOKENS} locale="en-AU" onNavigate={openInApp}>
  <SprintBoard view={view} />
  <Progress label="Tasks done" value={view.totals.byStatus.done} max={view.totals.all} />
</WebViewHost>;
```

| Prop                    | Notes                                                                                                                                                                             |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `theme`                 | `light` or `dark`. Default: the reader's system setting, so a page with one theme should set it.                                                                                  |
| `tokens`                | Values for the tokens, typed as `UsbTokenOverrides`. Used in light and dark.                                                                                                      |
| `locale`, `timeZone`    | For dates and numbers in views.                                                                                                                                                   |
| `onNavigate`            | `(url) => boolean or void`. Called on a plain click on a link. Return `false` to let the browser follow it. Clicks that ask for a new tab or window always stay with the browser. |
| `linkTarget`            | `_blank` (default) or `_self`, for links the browser follows.                                                                                                                     |
| `maxWidth`, `className` | For the container, which stacks its children and is as wide as its parent.                                                                                                        |

A view's own props win over the adapter. When rendering on a server, pass `now` to `SprintBoard` and set `locale` and `timeZone`, so the server and the browser write the same text. The components that use React context or hooks carry `'use client'`.

Another kind of host can fill in a `ViewHost` with `ViewHostProvider`, as the chat adapter does.

## Sprint board View

The View is the component wired to a host through [`@modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps) and built into one HTML file. The package exports it as a string, with what a server needs to serve it:

| Export                        | Value                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `SPRINT_BOARD_VIEW_HTML`      | The HTML file as a string.                                                        |
| `SPRINT_BOARD_VIEW_URI`       | `ui://unisoul/sprint-board-v1.html`                                               |
| `SPRINT_BOARD_VIEW_MIME_TYPE` | `text/html;profile=mcp-app`                                                       |
| `SPRINT_BOARD_VIEW_META`      | Resource `_meta`: `ui.csp` with empty domain lists, and `ui.prefersBorder: true`. |
| `SPRINT_BOARD_VIEW_RESOURCE`  | The resource descriptor (`uri`, `name`, `title`, `mimeType`, `_meta`).            |
| `sprintBoardViewContents()`   | One entry for the `contents` of a `resources/read` result.                        |

A server serves it like this, and points a tool at it with `_meta.ui.resourceUri`:

```ts
import { SPRINT_BOARD_VIEW_URI, sprintBoardViewContents, toSprintView } from '@unisoul-ai/views';

// resources/read for SPRINT_BOARD_VIEW_URI
return { contents: [sprintBoardViewContents()] };

// the tool: a text summary for hosts with no MCP Apps, and the SprintView for the View
return {
  content: [{ type: 'text', text: summary }],
  structuredContent: toSprintView(board, { limit }),
};
```

What the View does:

- It takes the tool result's `structuredContent`, checks it with `isSprintView`, and renders it. Missing or malformed data, a failed tool call or a cancelled one shows the error state.
- It follows the host's theme, style variables, locale, time zone and safe area insets, and reports its size so the host can fit the frame.
- Refresh calls the same tool again with the same arguments, when the host can call server tools and says which tool opened the View. If that fails, the last board stays and is marked out of date. The View makes no other call and writes nothing.
- Task links open through the host when it can open links.

The View is tested end to end against the local server and a test MCP Apps host in [`packages/mcp-local/tests/apps-host`](../mcp-local/tests/apps-host). Which hosts show the board is tracked in [docs/mcp-apps-compatibility.md](../../docs/mcp-apps-compatibility.md).

What the file is:

- One file. The script and the stylesheet are inlined, and it loads nothing else: no other script, stylesheet, image, font or frame, and it makes no network request. So it runs under the strict default CSP, and `SPRINT_BOARD_VIEW_META` asks for no extra domains.
- No data. The HTML is the same for everyone and holds no board data, secrets or tokens. The board arrives from the host after the View loads.
- Versioned. Hosts may cache a View by its URI. A change that needs hosts to fetch a new copy gets a new URI (`sprint-board-v2.html`).

### Build

`pnpm build` runs [`scripts/build-view.mjs`](scripts/build-view.mjs) and then `tsc`. The script bundles `src/adapters/mcp-app/main.tsx` with esbuild (React, the View code and the ext-apps `App` in one minified ES module), builds the stylesheet from `src/tokens.ts`, `src/styles/primitives.css` and `src/board/sprint-board.css`, and writes two generated modules that are not committed: `src/generated/sprint-board-html.ts` and `src/generated/views-css.ts`. `typecheck` and `test` run the script first, so they work on a fresh checkout. `build` also writes `dist/styles.css` and `dist/tokens.css`. The View is about 470 kB, 137 kB gzipped; most of that is React DOM and the MCP client the ext-apps `App` is built on.
