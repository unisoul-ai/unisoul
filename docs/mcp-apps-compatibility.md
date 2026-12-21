# MCP Apps host compatibility

Which hosts show the sprint board, and how we know.

`sprint_view` returns a sprint three ways at once: a View for hosts that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) (the `io.modelcontextprotocol/ui` extension), the board as `structuredContent` (`SprintView` v1), and a text summary. A host that does not show the View still gets the summary, so every row below has a working answer. The View is `ui://unisoul/sprint-board-v1.html`, served by [`@unisoul-ai/mcp-local`](../packages/mcp-local) and built in [`packages/views`](../packages/views).

## Matrix

Last updated 21 December 2026.

| Host                    | MCP Apps support       | Renders board | Theming                                   | Sizing                                            | Refresh / links                                       | Text fallback | Evidence                                                                                                                                                     | Status      |
| ----------------------- | ---------------------- | ------------- | ----------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| Automated host (jsdom)  | Yes (ext-apps host)    | Yes           | Light, dark, theme change, host variables | Size reports, narrow width, safe-area insets [^1] | Refresh through the host; links through the host [^2] | Yes           | [`apps-host.test.ts`](../packages/mcp-local/tests/apps-host/apps-host.test.ts), 18 tests, run by `pnpm test`                                                 | Pass        |
| Claude Desktop          | Yes                    | Yes           | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | Live smoke test by a maintainer (Ben), 21 December 2026: the Sprint 5 board rendered inline from the hosted connector, after reconnecting the connector [^3] | Pass        |
| Claude (web)            | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | None yet                                                                                                                                                     | Not checked |
| Claude (mobile)         | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | None yet. One try on 21 December 2026 showed only the text, before the connector was reconnected; it has not been tried again [^3]                           | Not checked |
| ChatGPT                 | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | None yet                                                                                                                                                     | Not checked |
| Cursor                  | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | None yet                                                                                                                                                     | Not checked |
| VS Code, GitHub Copilot | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | None yet                                                                                                                                                     | Not checked |
| Goose                   | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | None yet                                                                                                                                                     | Not checked |
| MCPJam                  | Not checked            | Not checked   | Not checked                               | Not checked                                       | Not checked                                           | Not checked   | None yet                                                                                                                                                     | Not checked |
| Grok Bot                | Not expected (no View) | Not expected  | Does not apply                            | Does not apply                                    | Does not apply                                        | Expected      | None yet. The harness covers the same path: a client that does not declare the extension gets the text summary                                               | Not checked |

[^1]: jsdom has no layout engine. The harness sets the document size and fires the resize itself, then checks the View reports that size to the host. It does not check how the board looks at a width.

[^2]: Also checked: a host that cannot call server tools is offered no Refresh, and a host that does not open links leaves them as ordinary links.

[^3]: A host can cache a connector's tool list. If a host that should show the board shows only text, reconnect the connector so it reads `sprint_view` and its View again, then retry.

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

## Checking a host by hand

1. Connect the host to `unisoul mcp` (or the hosted connector) with a store that has an active sprint. If the host was connected before `sprint_view` existed, reconnect it.
2. Ask for the sprint board. Note whether the board renders inline or only the text summary appears.
3. If it renders: switch the host between light and dark; narrow the window or use a phone; press Refresh after changing a task; open a task link.
4. Add or update the row above with the date, what you saw and the host version, and set the status.
