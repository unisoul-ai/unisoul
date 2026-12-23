import type {
  App,
  McpUiHostCapabilities,
  McpUiHostContext,
  McpUiStyles,
  McpUiTheme,
} from '@modelcontextprotocol/ext-apps';
import type { SprintView } from '../../contract.js';
import { isSprintView } from '../../validate.js';

/** The part of the ext-apps `App` the View uses. Tests pass a fake. */
export type SprintBoardBridge = Pick<
  App,
  | 'connect'
  | 'getHostContext'
  | 'getHostCapabilities'
  | 'callServerTool'
  | 'openLink'
  | 'ontoolinput'
  | 'ontoolresult'
  | 'ontoolcancelled'
  | 'onhostcontextchanged'
>;

/** A tool result as the View reads it: only these fields, and none trusted. */
export interface ToolResultLike {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown;
}

export interface SprintBoardViewState {
  /** The last good board. Kept when a refresh fails. */
  view: SprintView | null;
  /** What went wrong, for the reader. */
  error: string | null;
  refreshing: boolean;
  /** True when the host can call the tool again for a fresh board. */
  canRefresh: boolean;
  /** True when the host opens links for the View. */
  canOpenLinks: boolean;
  theme: McpUiTheme | undefined;
  styles: McpUiStyles | undefined;
  locale: string | undefined;
  timeZone: string | undefined;
  safeAreaInsets: McpUiHostContext['safeAreaInsets'];
}

export const SPRINT_BOARD_VIEW_MESSAGES = {
  connect: 'The view could not connect to the app that opened it.',
  malformed: 'The board data was missing or not in the expected format.',
  tool: 'The sprint could not be read.',
  cancelled: 'The request for the board was cancelled.',
  refresh: 'The board could not be read again.',
} as const;

const ERROR_TEXT_MAX = 300;

/** The first text block of a tool result, shortened. It is shown as text, never as markup. */
function resultText(result: ToolResultLike): string | null {
  if (!Array.isArray(result.content)) return null;
  for (const block of result.content as unknown[]) {
    if (typeof block !== 'object' || block === null) continue;
    const { type, text } = block as { type?: unknown; text?: unknown };
    if (type === 'text' && typeof text === 'string' && text.trim() !== '') {
      const trimmed = text.trim();
      return trimmed.length > ERROR_TEXT_MAX ? `${trimmed.slice(0, ERROR_TEXT_MAX)}…` : trimmed;
    }
  }
  return null;
}

/**
 * Holds what the sprint board View shows and talks to the host for it: takes
 * the tool result, checks it is a SprintView, follows the host's theme and
 * locale, and reads the board again on request by calling the same tool with
 * the same arguments. It never writes anything.
 */
export class SprintBoardController {
  private state: SprintBoardViewState = {
    view: null,
    error: null,
    refreshing: false,
    canRefresh: false,
    canOpenLinks: false,
    theme: undefined,
    styles: undefined,
    locale: undefined,
    timeZone: undefined,
    safeAreaInsets: undefined,
  };
  private readonly listeners = new Set<() => void>();
  private toolName: string | null = null;
  private toolArguments: Record<string, unknown> = {};
  private serverTools = false;

  constructor(private readonly bridge: SprintBoardBridge) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): SprintBoardViewState => this.state;

  /** Register the handlers, then connect. Handlers go first so no notification is missed. */
  async start(): Promise<void> {
    const { bridge } = this;
    bridge.ontoolinput = (params) => {
      this.toolArguments = params.arguments ?? {};
    };
    bridge.ontoolresult = (result) => this.receive(result);
    bridge.ontoolcancelled = () => {
      if (!this.state.view) this.set({ error: SPRINT_BOARD_VIEW_MESSAGES.cancelled });
    };
    bridge.onhostcontextchanged = (context) => this.applyContext(context);
    try {
      await bridge.connect();
    } catch {
      this.set({ error: SPRINT_BOARD_VIEW_MESSAGES.connect });
      return;
    }
    const capabilities: McpUiHostCapabilities | undefined = bridge.getHostCapabilities();
    this.serverTools = capabilities?.serverTools !== undefined;
    this.set({ canOpenLinks: capabilities?.openLinks !== undefined });
    this.applyContext(bridge.getHostContext() ?? {});
  }

  /** Read the board again through the host. Keeps the last board if that fails. */
  readonly refresh = async (): Promise<void> => {
    const name = this.toolName;
    if (!this.state.canRefresh || !name || this.state.refreshing) return;
    this.set({ refreshing: true });
    try {
      const result = await this.bridge.callServerTool({ name, arguments: this.toolArguments });
      this.receive(result, SPRINT_BOARD_VIEW_MESSAGES.refresh);
    } catch {
      this.set({ error: SPRINT_BOARD_VIEW_MESSAGES.refresh });
    } finally {
      this.set({ refreshing: false });
    }
  };

  /** Ask the host to open a link. A sandboxed frame cannot open one itself. */
  readonly openLink = (url: string): void => {
    void this.bridge.openLink({ url }).catch(() => undefined);
  };

  private receive(result: ToolResultLike, fallback?: string): void {
    if (result.isError) {
      this.set({ error: resultText(result) ?? fallback ?? SPRINT_BOARD_VIEW_MESSAGES.tool });
      return;
    }
    const data = result.structuredContent;
    if (!isSprintView(data)) {
      this.set({ error: SPRINT_BOARD_VIEW_MESSAGES.malformed });
      return;
    }
    this.set({ view: data, error: null });
  }

  /** The host sends only the fields that changed, so absent fields keep their value. */
  private applyContext(context: McpUiHostContext): void {
    const patch: Partial<SprintBoardViewState> = {};
    if (context.theme === 'light' || context.theme === 'dark') patch.theme = context.theme;
    if (context.styles?.variables) patch.styles = context.styles.variables;
    if (typeof context.locale === 'string') patch.locale = context.locale;
    if (typeof context.timeZone === 'string') patch.timeZone = context.timeZone;
    if (context.safeAreaInsets) patch.safeAreaInsets = context.safeAreaInsets;
    const name = context.toolInfo?.tool.name;
    if (typeof name === 'string' && name !== '') this.toolName = name;
    patch.canRefresh = this.serverTools && this.toolName !== null;
    this.set(patch);
  }

  private set(patch: Partial<SprintBoardViewState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
