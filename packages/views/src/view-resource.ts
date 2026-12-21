import { SPRINT_BOARD_VIEW_HTML } from './generated/sprint-board-html.js';

export { SPRINT_BOARD_VIEW_HTML };

/**
 * URI of the sprint board View. The `v1` is the View's own version: hosts may
 * cache a View by URI, so a change that needs a fresh copy gets a new URI.
 */
export const SPRINT_BOARD_VIEW_URI = 'ui://unisoul/sprint-board-v1.html';

/** MIME type of an MCP Apps View. */
export const SPRINT_BOARD_VIEW_MIME_TYPE = 'text/html;profile=mcp-app';

/**
 * Resource `_meta` for the View. The empty domain lists ask for the strict
 * default CSP: no network requests, and no scripts, styles, images, fonts or
 * frames from another origin. The View is one file and needs none.
 */
export const SPRINT_BOARD_VIEW_META = {
  ui: {
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
    prefersBorder: true,
  },
} as const satisfies {
  ui: {
    csp: { connectDomains: string[]; resourceDomains: string[]; frameDomains: string[] };
    prefersBorder: boolean;
  };
};

/** The View as a resource descriptor, for `resources/list`. */
export const SPRINT_BOARD_VIEW_RESOURCE = {
  uri: SPRINT_BOARD_VIEW_URI,
  name: 'sprint-board',
  title: 'Sprint board',
  description: 'A read-only sprint board. It renders the SprintView a tool returns.',
  mimeType: SPRINT_BOARD_VIEW_MIME_TYPE,
  _meta: SPRINT_BOARD_VIEW_META,
} as const;

/** The View as resource contents, for the `contents` of a `resources/read` result. */
export function sprintBoardViewContents(): {
  uri: string;
  mimeType: string;
  text: string;
  _meta: typeof SPRINT_BOARD_VIEW_META;
} {
  return {
    uri: SPRINT_BOARD_VIEW_URI,
    mimeType: SPRINT_BOARD_VIEW_MIME_TYPE,
    text: SPRINT_BOARD_VIEW_HTML,
    _meta: SPRINT_BOARD_VIEW_META,
  };
}
