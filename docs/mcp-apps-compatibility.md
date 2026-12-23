# MCP Apps host compatibility

Which hosts show the sprint board, and how we know.

`sprint_view` returns a sprint three ways at once: a View for hosts that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) (the `io.modelcontextprotocol/ui` extension), the board as `structuredContent` (`SprintView` v1), and a text summary. A host that does not show the View still gets the summary, so every row below has a working answer. The View is `ui://unisoul/sprint-board-v1.html`, served by [`@unisoul-ai/mcp-local`](../packages/mcp-local) and built in [`packages/views`](../packages/views). The hosted Unisoul Gateway serves the same View and calls the tool `aa__sprint_view`.

## Matrix

Last updated 22 December 2026.

| Host                                   | MCP Apps support       | Renders board | Theming                                   | Sizing                                            | Refresh / links                                                             | Text fallback | Evidence                                                                                                                                                                                              | Status                         |
| -------------------------------------- | ---------------------- | ------------- | ----------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Automated host (jsdom)                 | Yes (ext-apps host)    | Yes           | Light, dark, theme change, host variables | Size reports, narrow width, safe-area insets [^1] | Refresh through the host; links through the host [^2]                       | Yes           | [`apps-host.test.ts`](../packages/mcp-local/tests/apps-host/apps-host.test.ts), 18 tests, run by `pnpm test`                                                                                          | Pass                           |
| Hosted Gateway, automated host (jsdom) | Yes (ext-apps host)    | Yes           | Theme and theme change                    | Not checked                                       | Refresh through the host, none without server tools; links through the host | Yes           | The hosted service's own host tests, 18 with no database and 3 on PostgreSQL. See [The hosted Gateway](#the-hosted-gateway)                                                                           | Pass, with one difference [^4] |
| Claude Desktop                         | Yes                    | Yes           | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | Live smoke test by a maintainer (Ben), 21 December 2026: the Sprint 5 board rendered inline from the hosted connector, after reconnecting the connector [^3]. This is the live host proof for Phase 2 | Pass                           |
| Claude (web)                           | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | None yet                                                                                                                                                                                              | Not checked                    |
| Claude (mobile)                        | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | None yet. One try on 21 December 2026 showed only the text, before the connector was reconnected; it has not been tried again [^3]                                                                    | Not checked                    |
| ChatGPT                                | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | None yet                                                                                                                                                                                              | Not checked                    |
| Cursor                                 | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | None yet                                                                                                                                                                                              | Not checked                    |
| VS Code, GitHub Copilot                | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | None yet                                                                                                                                                                                              | Not checked                    |
| Goose                                  | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | None yet                                                                                                                                                                                              | Not checked                    |
| MCPJam                                 | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                                                 | Not checked   | None yet                                                                                                                                                                                              | Not checked                    |
| Grok Bot                               | Not expected (no View) | Not expected  | Does not apply                            | Does not apply                                    | Does not apply                                                              | Expected      | None yet. The harness covers the same path: a client that does not declare the extension gets the text summary                                                                                        | Not checked                    |

[^1]: jsdom has no layout engine. The harness sets the document size and fires the resize itself, then checks the View reports that size to the host. It does not check how the board looks at a width.

[^2]: Also checked: a host that cannot call server tools is offered no Refresh, and a host that does not open links leaves them as ordinary links.

[^3]: A host can cache a connector's tool list. If a host that should show the board shows only text, reconnect the connector so it reads `sprint_view` and its View again, then retry.

[^4]: On hosted, a tool error from `aa__sprint_view` is a JSON-RPC error on HTTP 400, not an `isError: true` result, so the View's tool-error state is not reached. See [The hosted Gateway](#the-hosted-gateway).

Only Claude Desktop has been checked live. Every other host row is still **Not checked**.

Status values: **Pass** (the board rendered and the checks in the row held), **Text only** (the host shows the summary, as designed), **Fail** (something broke; link the issue), **Not checked**.

## The automated host

[`packages/mcp-local/tests/apps-host`](../packages/mcp-local/tests/apps-host) is a small MCP Apps host for tests. It starts the built local server as a child process on stdio with a seeded memory database, connects an MCP client that declares the extension, loads the View from `resources/read` into a jsdom frame, and talks to it with the host side of `@modelcontextprotocol/ext-apps` (`AppBridge` over `PostMessageTransport`). It runs with the rest of the suite:

```sh
pnpm build
pnpm --filter @unisoul-ai/mcp-local test
```

What it checks:

| Area                 | Check                                                                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server               | `initialize` advertises `resources` and the `io.modelcontextprotocol/ui` extension.                                                                  |
| Server               | `tools/list` gives `sprint_view` a `_meta.ui.resourceUri` (and the older flat key) that the ext-apps host lookup resolves.                           |
| Server               | `resources/read` returns the HTML with `text/html;profile=mcp-app` and the strict CSP `_meta` (no external domains).                                 |
| Server               | `sprint_view` `structuredContent` passes `isSprintView` and the `SprintView` v1 JSON Schema.                                                         |
| Handshake and render | The View completes `ui/initialize`, then shows six columns whose counts and cards match the board the tool returned.                                 |
| Theming              | Dark at start, a change to light, and host style variables reach the document.                                                                       |
| Sizing               | The View reports its size; a narrow width and safe-area insets are applied and the board stays.                                                      |
| Refresh              | Refresh calls `sprint_view` again through the host with the same arguments and shows the changed board. No Refresh in a host with no server tools.   |
| Links                | A task link is sent to the host to open. In a host that does not open links it stays an ordinary `target="_blank"` link.                             |
| Failures             | A tool error shows the server's message. A cancelled call says so. A result with no or wrong `structuredContent` shows an error, not a broken board. |
| Empty states         | An empty sprint, no active sprint, and a truncated board (501 tasks, 500 listed, the notice shown).                                                  |
| Text fallback        | A client that does not declare the extension still lists `sprint_view` and gets the text summary and the board data.                                 |
| Safety               | In every case the View logs no error and touches no network API (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `sendBeacon`).     |

What jsdom cannot check, so a real host still has to:

- **Module script loading.** jsdom does not run `<script type="module">`. The harness evaluates the View's one inline script as written. Whether a host's frame loads the module script is checked only by a live test.
- **The sandbox and CSP.** No sandboxed iframe, no origin isolation and no Content-Security-Policy are applied. The View's static no-network checks are in [`view-bundle.test.ts`](../packages/views/tests/view-bundle.test.ts).
- **`postMessage` details.** jsdom sets no `event.source`, so the harness delivers each message with the source a browser would set, copied with `structuredClone`.
- **Layout and CSS.** No layout, media or container queries, so nothing visual: column stacking at narrow widths, colours and contrast are not checked here. The component's accessibility checks are in [`sprint-board.test.tsx`](../packages/views/tests/sprint-board.test.tsx).
- **Host chrome.** Display modes, borders, how a host fits the frame to the reported size, and what the model does with the text summary.

A headless-Chromium run of the ext-apps `basic-host` would cover the first four. It is not here because it needs a browser installed in CI, which the current test command does not have.

## The hosted Gateway

The hosted Unisoul Gateway has a twin of this harness in the hosted service's private repo (`unisoul-ai/agent-anything`, `apps/gateway/tests/apps-host`, added in pull request #785, merge `d4dcc4b9258d`, UVE-626). It connects an MCP client to the Gateway over Streamable HTTP, loads the View from `resources/read` into a jsdom frame and drives it with the same ext-apps `AppBridge`. The repo is private, so the files are named here, not linked.

- `apps-host.test.ts`: 18 tests with no database. The board comes from a seeded read.
- `apps-host.integration.test.ts`: 3 tests on PostgreSQL with nothing stubbed.

The hosted Gateway passes the same automated host checks as the local server:

| Area                 | Check                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server               | `initialize` advertises `resources` and the `io.modelcontextprotocol/ui` extension.                                                                                   |
| Server               | `tools/list` gives `aa__sprint_view` its `ui` `resourceUri`, both in the full list and when the compact catalogue trims tools.                                        |
| Server               | `resources/list`, `resources/templates/list` and `resources/read` return `text/html;profile=mcp-app` with the strict CSP `_meta` and the vendored HTML byte for byte. |
| Server               | The result has `structuredContent` (`SprintView` v1) and the text summary.                                                                                            |
| Handshake and render | The View completes `ui/initialize`, then shows six columns that match the result.                                                                                     |
| Theming              | The host theme and a theme change.                                                                                                                                    |
| Refresh              | Refresh re-reads through the host and reaches the Gateway with the same arguments.                                                                                    |
| Links                | A task link goes to the host's open-link.                                                                                                                             |
| Empty states         | An empty sprint and an unknown sprint show as empty states.                                                                                                           |
| Failures             | A result with no `structuredContent` shows the View's error state.                                                                                                    |
| Text fallback        | A client that does not declare the extension still gets the text summary and the board data.                                                                          |
| `aa__call_tool`      | A call through `aa__call_tool` returns the same content as a direct call.                                                                                             |
| Safety               | The View logs no error and touches no network API.                                                                                                                    |
| Tenancy              | On PostgreSQL, another workspace never sees the board.                                                                                                                |

The View files the Gateway serves are a vendored copy of `packages/views`, pinned by SHA-256 in a test, so an edit to the copy fails.

**One hosted difference.** A tool error from `aa__sprint_view` (an unknown `project_id`, `sprint` together with `sprint_id`, or an unknown argument) currently comes back as a JSON-RPC error on HTTP 400, not as an `isError: true` result. The MCP client rejects the call, the host has no result to pass on, and the View's tool-error state is not reached on hosted. The local server returns an `isError` result and the View shows the server's message. A fix to return `isError` results on hosted, matching `mcp-local`, is in progress in `unisoul-ai/agent-anything`.

The hosted harness has the same jsdom limits as the local one, listed above. It does not check sizing, the standalone GET SSE stream, `tools/list_changed` or elicitation.

## Phase 2: isolation, accessibility and reliability (UVE-311)

What the Phase 2 validation covers, and the tests behind each point. Paths under `apps/gateway` are in the hosted service's private repo.

| Area                        | What holds                                                                                                                                                                                                                                                                                    | Evidence                                                                                                                                                                                                                                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Isolation                   | The View is made to run in a host's sandboxed iframe. Its resource asks for the strict CSP `_meta` with no external domains, on the local server and on hosted.                                                                                                                               | [`view-bundle.test.ts`](../packages/views/tests/view-bundle.test.ts); both `apps-host.test.ts` files                                                                                                                                                          |
| No external network calls   | The bundle is one HTML file that loads no other file and no remote code, styles or fonts. In every harness case the View touches no network API. Its only server call is the tool it was opened by, through the host.                                                                         | [`view-bundle.test.ts`](../packages/views/tests/view-bundle.test.ts); [`view-app.test.tsx`](../packages/views/tests/view-app.test.tsx); the network-API checks in both `apps-host.test.ts` files                                                              |
| Keyboard                    | The column strip and every control take focus, and the stylesheet has a visible focus style.                                                                                                                                                                                                  | [`sprint-board.test.tsx`](../packages/views/tests/sprint-board.test.tsx)                                                                                                                                                                                      |
| Accessibility (axe)         | No axe violations on a full, dark, truncated, stale, empty, loading or error board, or on the View as a whole page.                                                                                                                                                                           | [`sprint-board.test.tsx`](../packages/views/tests/sprint-board.test.tsx); [`view-app.test.tsx`](../packages/views/tests/view-app.test.tsx)                                                                                                                    |
| Reduced motion and contrast | The one transition is applied only under `prefers-reduced-motion: no-preference`, and there is a `forced-colors` style. Colours come from host tokens with light and dark fallbacks. A test checks the contrast of the built-in colours; contrast under a host's own colours is not measured. | [`tokens.test.ts`](../packages/views/tests/tokens.test.ts); the CSS checks in [`sprint-board.test.tsx`](../packages/views/tests/sprint-board.test.tsx)                                                                                                        |
| Host context and theme      | The host theme, style variables, locale, time zone and safe-area insets are applied, and a change is followed.                                                                                                                                                                                | [`view-app.test.tsx`](../packages/views/tests/view-app.test.tsx); both `apps-host.test.ts` files                                                                                                                                                              |
| Authorization on each read  | On hosted, resources and the tool need an authenticated Agent, and each board read is scoped to the calling workspace. Another workspace never gets the sprint, project or tasks. A Handoff runner profile gets no View.                                                                      | `apps/gateway/tests/apps-host/apps-host.integration.test.ts`; `apps/gateway/tests/sprint-view-tool.integration.test.ts`; `apps/gateway/tests/sprint-view-tool.test.ts`; `apps/gateway/tests/sprint-view-runner.test.ts`                                       |
| Invalid inputs              | Both sprint arguments together, an unknown argument and an unknown `project_id` are refused. A malformed result, or one with no `structuredContent`, shows the error state and not a broken board.                                                                                            | [`apps-host.test.ts`](../packages/mcp-local/tests/apps-host/apps-host.test.ts); [`validate.test.ts`](../packages/views/tests/validate.test.ts); `apps/gateway/tests/sprint-view-tool.test.ts`. On hosted the refusal is not yet an `isError` result, see [^4] |
| Empty data                  | An empty sprint, no active sprint and an unknown sprint are results with their own empty states.                                                                                                                                                                                              | [`apps-host.test.ts`](../packages/mcp-local/tests/apps-host/apps-host.test.ts); [`sprint-board.test.tsx`](../packages/views/tests/sprint-board.test.tsx); the hosted `apps-host.test.ts`                                                                      |
| Large data                  | A board of 501 tasks lists the first 500, keeps the true counts and shows a truncation notice.                                                                                                                                                                                                | [`apps-host.test.ts`](../packages/mcp-local/tests/apps-host/apps-host.test.ts); [`sprint-board.test.tsx`](../packages/views/tests/sprint-board.test.tsx)                                                                                                      |
| Stale data                  | An old board is marked as possibly out of date, with its age. When a refresh fails or returns a malformed result, the last board stays and is marked out of date.                                                                                                                             | [`sprint-board.test.tsx`](../packages/views/tests/sprint-board.test.tsx); [`view-app.test.tsx`](../packages/views/tests/view-app.test.tsx)                                                                                                                    |
| Text fallback               | A host without MCP Apps still lists the tool and gets the text summary and the board data.                                                                                                                                                                                                    | Both `apps-host.test.ts` files                                                                                                                                                                                                                                |

What this does not cover:

- **The real sandbox, CSP and layout.** jsdom applies no sandboxed iframe, no origin isolation, no Content-Security-Policy and no layout. The tests show the View asks for the strict CSP and makes no network call of its own. They do not show a host enforcing it. Contrast and how the board looks at a width are not measured.
- **Live hosts.** Only Claude Desktop has been checked live (Ben, 21 December 2026), and that check covered rendering only: theming, sizing, Refresh and links were not checked there. Live checks of the other hosts are optional and still pending.
- **Hosted tool errors.** The View's tool-error state is not reached on hosted until the `isError` fix lands.

**Phase 2 status (22 December 2026):** the automated checks pass on the local server and on the hosted Gateway, and the board has rendered live in Claude Desktop. Still open: the hosted `isError` fix, and the optional live checks of other hosts.

## Checking a host by hand

1. Connect the host to `unisoul mcp` (or the hosted connector) with a store that has an active sprint. If the host was connected before `sprint_view` existed, reconnect it.
2. Ask for the sprint board. Note whether the board renders inline or only the text summary appears.
3. If it renders: switch the host between light and dark; narrow the window or use a phone; press Refresh after changing a task; open a task link.
4. Add or update the row above with the date, what you saw and the host version, and set the status.
