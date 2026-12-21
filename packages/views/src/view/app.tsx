import { applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { useEffect, useState, useSyncExternalStore, type JSX } from 'react';
import { SprintBoard } from '../board/sprint-board.js';
import type { SprintBoardController } from './controller.js';

/** How often the View checks whether its board has gone out of date. */
const CLOCK_TICK_MS = 30_000;

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function systemTheme(): 'light' | 'dark' {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

/** The sprint board View: the board component wired to a controller. */
export function SprintBoardApp({ controller }: { controller: SprintBoardController }): JSX.Element {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const now = useNow();
  const theme = state.theme ?? systemTheme();
  const { styles, safeAreaInsets: insets } = state;

  // The host's theme and style variables go on the document, so the board's
  // tokens pick them up and native controls follow the theme.
  useEffect(() => applyDocumentTheme(theme), [theme]);
  useEffect(() => {
    if (styles) applyHostStyleVariables(styles);
  }, [styles]);
  useEffect(() => {
    const { style } = document.body;
    style.padding = insets
      ? `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px`
      : '';
  }, [insets]);

  return (
    <main>
      <SprintBoard
        view={state.view}
        error={state.error}
        onRefresh={state.canRefresh ? () => void controller.refresh() : undefined}
        refreshing={state.refreshing}
        onOpenLink={state.canOpenLinks ? controller.openLink : undefined}
        now={now}
        theme={theme}
        locale={state.locale}
        timeZone={state.timeZone}
        headingLevel={1}
      />
    </main>
  );
}
