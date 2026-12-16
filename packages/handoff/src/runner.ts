/**
 * The local runner: the in-process stand-in for the hosted background jobs.
 * Every tick it times out overdue tasks, then sends due result webhooks.
 * Ticks never overlap, the timer does not keep the process alive, and both
 * steps are safe when several processes (an MCP server and the CLI) share
 * one database.
 */
import type { HandoffService } from './service.js';

export const HANDOFF_RUNNER_INTERVAL_MS = 15_000;

export interface HandoffRunner {
  /** One pass now. Resolves when it is done. */
  tick(): Promise<{ expired: number; delivered: number; failed: number; retrying: number }>;
  stop(): void;
}

export function startHandoffRunner(
  service: HandoffService,
  options: { intervalMs?: number; onError?: (error: unknown) => void } = {},
): HandoffRunner {
  let running: Promise<{
    expired: number;
    delivered: number;
    failed: number;
    retrying: number;
  }> | null = null;
  const tick = () => {
    running ??= (async () => {
      try {
        const expired = await service.expireTasks();
        const sent = await service.deliverResults();
        return { expired: expired.length, ...sent };
      } finally {
        running = null;
      }
    })();
    return running;
  };
  const timer = setInterval(() => {
    tick().catch((error: unknown) => options.onError?.(error));
  }, options.intervalMs ?? HANDOFF_RUNNER_INTERVAL_MS);
  timer.unref?.();
  return {
    tick,
    stop() {
      clearInterval(timer);
    },
  };
}
