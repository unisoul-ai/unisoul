/**
 * Row storage under the local stores. A backend only reads and writes rows;
 * every rule (status guards, grants, queueing) lives in `LocalHandoffStore`,
 * so the SQLite and in-memory stores behave the same.
 */
import type {
  HandoffDelivery,
  HandoffFireAttempt,
  HandoffGrant,
  HandoffResultWebhook,
  HandoffTarget,
  HandoffTask,
} from './types.js';
import type { ListTasksOptions } from './store.js';

export interface HandoffBackend {
  /** Runs `fn` atomically. Nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T;

  getTarget(id: string): HandoffTarget | undefined;
  listTargets(): HandoffTarget[];
  insertTarget(target: HandoffTarget): void;
  updateTarget(target: HandoffTarget): void;
  deleteTarget(id: string): boolean;

  getGrant(targetId: string, grantee: string): HandoffGrant | undefined;
  listGrants(targetId: string): HandoffGrant[];
  insertGrant(grant: HandoffGrant): void;
  deleteGrant(targetId: string, grantee: string): boolean;

  getTask(id: string): HandoffTask | undefined;
  listTasks(options: ListTasksOptions): HandoffTask[];
  /** Open tasks with a deadline before `now`, earliest deadline first. */
  listOverdueTasks(now: Date, limit: number): HandoffTask[];
  insertTask(task: HandoffTask): void;
  updateTask(task: HandoffTask): void;

  insertFireAttempt(attempt: HandoffFireAttempt): void;
  updateFireAttempt(attempt: HandoffFireAttempt): void;
  listFireAttempts(taskId: string): HandoffFireAttempt[];

  getWebhook(agentConnectionId: string): HandoffResultWebhook | undefined;
  listWebhooks(): HandoffResultWebhook[];
  upsertWebhook(webhook: HandoffResultWebhook): void;
  deleteWebhook(agentConnectionId: string): boolean;

  getDelivery(id: string): HandoffDelivery | undefined;
  findDelivery(dispatchTaskId: string, event: string): HandoffDelivery | undefined;
  listDeliveries(options: { dispatchTaskId?: string }): HandoffDelivery[];
  /** Pending deliveries due at `now`, oldest first. */
  listDueDeliveries(now: Date, limit: number): HandoffDelivery[];
  insertDelivery(delivery: HandoffDelivery): void;
  updateDelivery(delivery: HandoffDelivery): void;
  deletePendingDeliveries(agentConnectionId: string): void;

  close(): void;
}
