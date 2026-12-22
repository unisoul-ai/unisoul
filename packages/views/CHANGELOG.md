# Changelog

## 0.3.3 - 2026-12-22

- Tests and docs only, no change to the View: it is now checked end to end against `@unisoul-ai/mcp-local` and a test MCP Apps host (`packages/mcp-local/tests/apps-host`). The first host compatibility matrix is in [docs/mcp-apps-compatibility.md](../../docs/mcp-apps-compatibility.md).

## 0.3.2 - 2026-12-21

- New package (private for now, not on npm). `SprintView` v1: the data contract for a read-only sprint board, as TypeScript types and a JSON Schema (`schema/sprint-view.v1.json`, also exported as `SPRINT_VIEW_V1_SCHEMA`).
- `toSprintView(board, options)`: a pure mapper from a sprint board (the shape of `MemoryBoard` in `@unisoul-ai/memory`) to a `SprintView`. Column counts and totals come from the sprint's own counts, never from the task list, which may be truncated. Covers no active sprint, sprint not found, an empty sprint and truncated boards.
- `SprintBoard`: a read-only React component for a `SprintView`, exported from `@unisoul-ai/views/react` with its stylesheet as `SPRINT_BOARD_CSS`. Six columns in board order with their counts for the whole sprint, task cards, the sprint header, the project a board is filtered to and the time the board was read, plus loading, error, empty (`no_active_sprint`, `sprint_empty`, `not_found`), stale and truncated states. Plain CSS with `--usb-*` custom-property tokens that follow the MCP Apps host style variables, light and dark, with a stacked layout in narrow containers. Keyboard and screen-reader support, checked with axe. React 18 or 19 is an optional peer dependency.
- The sprint board View: the component wired to a host with `@modelcontextprotocol/ext-apps` and bundled into one self-contained HTML file, exported as the string `SPRINT_BOARD_VIEW_HTML`. Its URI is `ui://unisoul/sprint-board-v1.html` (`SPRINT_BOARD_VIEW_URI`) and its MIME type is `text/html;profile=mcp-app` (`SPRINT_BOARD_VIEW_MIME_TYPE`). `SPRINT_BOARD_VIEW_META` is the resource `_meta` for the strict default CSP with no external domains; `SPRINT_BOARD_VIEW_RESOURCE` and `sprintBoardViewContents()` are the shapes for `resources/list` and `resources/read`. The View renders the tool result's `structuredContent`, follows the host's theme, locale and time zone, and can read the board again by calling the same tool. It loads no other file, makes no network request and holds no board data.
- `isSprintView(value)`: a structural check that a value is a `SprintView` v1.
