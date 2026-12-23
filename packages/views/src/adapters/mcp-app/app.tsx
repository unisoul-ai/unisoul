import { useEffect, useState, useSyncExternalStore, type JSX } from 'react';
import { SprintBoard } from '../../board/sprint-board.js';
import type { SprintBoardController } from './controller.js';
import { McpAppHost } from './mcp-app-host.js';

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

/** The sprint board View: the board component wired to a controller. */
export function SprintBoardApp({ controller }: { controller: SprintBoardController }): JSX.Element {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const now = useNow();
  return (
    <main>
      <McpAppHost state={state} openLink={controller.openLink}>
        <SprintBoard
          view={state.view}
          error={state.error}
          onRefresh={state.canRefresh ? () => void controller.refresh() : undefined}
          refreshing={state.refreshing}
          now={now}
          headingLevel={1}
        />
      </McpAppHost>
    </main>
  );
}
