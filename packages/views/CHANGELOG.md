# Changelog

## 0.3.12 - 2026-12-31

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.11 - 2026-12-29

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.10 - 2026-12-29

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.9 - 2026-12-27

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.8 - 2026-12-27

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.7 - 2026-12-26

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.6 - 2026-12-26

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.5 - 2026-12-26

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.4 - 2026-12-25

- **First public release on npm.** `"private": true` is removed, so this release publishes `@unisoul-ai/views` with the other `@unisoul-ai` packages.
- **Shared visual tokens.** The `--usb-*` tokens are defined once and exported from `@unisoul-ai/views/tokens` (`USB_TOKENS`, `usbTokenStyle`, `usbTokensCss`, and the `UsbTokenName` and `UsbTokenOverrides` types). `@unisoul-ai/views/tokens.css` is the tokens alone.
- **Primitives.** Badge, card, table, progress and state primitives, exported from `@unisoul-ai/views/react`. The sprint board is built from them and looks the same in chat hosts.
- **Web host adapter.** The host side is split into an MCP Apps chat adapter and a web adapter that fill in the same `ViewHost`. `@unisoul-ai/views/react` also exports `WebViewHost`, `ViewHostProvider`, `useViewHost`, `ViewLink` and the whole stylesheet as `VIEWS_CSS`. `@unisoul-ai/views/styles.css` is the whole stylesheet: tokens, primitives and the sprint board.
- **Fixtures.** `@unisoul-ai/views/fixtures` exports `SPRINT_VIEW_V1_FIXTURES`: example boards for tests, docs and previews.
- **Custom statuses.** `SprintView` v1 takes 1 to 24 columns instead of exactly six. A column's `status` is a string, and a column can carry `label`, `category` (`todo`, `active`, `waiting` or `done`) and `tone`. `totals.byStatus` has at least one count per column. New exports `SprintViewDefaultStatus`, `SPRINT_VIEW_STATUS_CATEGORIES`, `SprintViewStatusCategory` and `SPRINT_VIEW_COLUMNS_MAX`; `SPRINT_VIEW_STATUS_LABELS` is now keyed by the default statuses. Boards with the default six columns are unchanged.

## 0.3.3 - 2026-12-22

- Tests and docs only, no change to the View: it is now checked end to end against `@unisoul-ai/mcp-local` and a test MCP Apps host (`packages/mcp-local/tests/apps-host`). The first host compatibility matrix is in [docs/mcp-apps-compatibility.md](../../docs/mcp-apps-compatibility.md).

## 0.3.2 - 2026-12-21

- New package (private for now, not on npm). `SprintView` v1: the data contract for a read-only sprint board, as TypeScript types and a JSON Schema (`schema/sprint-view.v1.json`, also exported as `SPRINT_VIEW_V1_SCHEMA`).
- `toSprintView(board, options)`: a pure mapper from a sprint board (the shape of `MemoryBoard` in `@unisoul-ai/memory`) to a `SprintView`. Column counts and totals come from the sprint's own counts, never from the task list, which may be truncated. Covers no active sprint, sprint not found, an empty sprint and truncated boards.
- `SprintBoard`: a read-only React component for a `SprintView`, exported from `@unisoul-ai/views/react` with its stylesheet as `SPRINT_BOARD_CSS`. Six columns in board order with their counts for the whole sprint, task cards, the sprint header, the project a board is filtered to and the time the board was read, plus loading, error, empty (`no_active_sprint`, `sprint_empty`, `not_found`), stale and truncated states. Plain CSS with `--usb-*` custom-property tokens that follow the MCP Apps host style variables, light and dark, with a stacked layout in narrow containers. Keyboard and screen-reader support, checked with axe. React 18 or 19 is an optional peer dependency.
- The sprint board View: the component wired to a host with `@modelcontextprotocol/ext-apps` and bundled into one self-contained HTML file, exported as the string `SPRINT_BOARD_VIEW_HTML`. Its URI is `ui://unisoul/sprint-board-v1.html` (`SPRINT_BOARD_VIEW_URI`) and its MIME type is `text/html;profile=mcp-app` (`SPRINT_BOARD_VIEW_MIME_TYPE`). `SPRINT_BOARD_VIEW_META` is the resource `_meta` for the strict default CSP with no external domains; `SPRINT_BOARD_VIEW_RESOURCE` and `sprintBoardViewContents()` are the shapes for `resources/list` and `resources/read`. The View renders the tool result's `structuredContent`, follows the host's theme, locale and time zone, and can read the board again by calling the same tool. It loads no other file, makes no network request and holds no board data.
- `isSprintView(value)`: a structural check that a value is a `SprintView` v1.
