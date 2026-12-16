/** A handoff store with no file, for tests and embedders. Same rules as the SQLite store. */
import type { HandoffBackend } from './backend.js';
import { LocalHandoffStore, type LocalHandoffStoreOptions } from './local-store.js';
import type { ListTasksOptions } from './store.js';
import {
  isOpenStatus,
  type HandoffDelivery,
  type HandoffFireAttempt,
  type HandoffGrant,
  type HandoffResultWebhook,
  type HandoffTarget,
  type HandoffTask,
} from './types.js';

interface Tables {
  targets: Map<string, HandoffTarget>;
  grants: Map<string, HandoffGrant>;
  tasks: Map<string, HandoffTask>;
  attempts: Map<string, HandoffFireAttempt>;
  webhooks: Map<string, HandoffResultWebhook>;
  deliveries: Map<string, HandoffDelivery>;
}

const grantKey = (targetId: string, grantee: string) => `${targetId}\u0000${grantee}`;
const copy = <T>(value: T): T => ({ ...value });
const byTime = (a: Date, b: Date) => a.getTime() - b.getTime();

export class InMemoryBackend implements HandoffBackend {
  private tables: Tables = {
    targets: new Map(),
    grants: new Map(),
    tasks: new Map(),
    attempts: new Map(),
    webhooks: new Map(),
    deliveries: new Map(),
  };
  private depth = 0;

  transaction<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    // Snapshot for rollback: a throw leaves the tables as they were.
    const snapshot = Object.fromEntries(
      Object.entries(this.tables).map(([name, table]) => [name, new Map(table)]),
    ) as unknown as Tables;
    this.depth += 1;
    try {
      return fn();
    } catch (error) {
      this.tables = snapshot;
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  getTarget(id: string) {
    const row = this.tables.targets.get(id);
    return row && copy(row);
  }
  listTargets() {
    return [...this.tables.targets.values()]
      .map(copy)
      .sort((a, b) => byTime(a.createdAt, b.createdAt));
  }
  insertTarget(target: HandoffTarget) {
    this.tables.targets.set(target.id, copy(target));
  }
  updateTarget(target: HandoffTarget) {
    this.tables.targets.set(target.id, copy(target));
  }
  deleteTarget(id: string) {
    if (!this.tables.targets.delete(id)) return false;
    for (const [key, grant] of this.tables.grants) {
      if (grant.dispatchTargetId === id) this.tables.grants.delete(key);
    }
    for (const [key, task] of this.tables.tasks) {
      if (task.dispatchTargetId === id)
        this.tables.tasks.set(key, { ...task, dispatchTargetId: null });
    }
    for (const [key, attempt] of this.tables.attempts) {
      if (attempt.dispatchTargetId === id) {
        this.tables.attempts.set(key, { ...attempt, dispatchTargetId: null });
      }
    }
    return true;
  }

  getGrant(targetId: string, grantee: string) {
    const row = this.tables.grants.get(grantKey(targetId, grantee));
    return row && copy(row);
  }
  listGrants(targetId: string) {
    return [...this.tables.grants.values()]
      .filter((grant) => grant.dispatchTargetId === targetId)
      .map(copy)
      .sort((a, b) => byTime(a.createdAt, b.createdAt));
  }
  insertGrant(grant: HandoffGrant) {
    this.tables.grants.set(
      grantKey(grant.dispatchTargetId, grant.granteeAgentConnectionId),
      copy(grant),
    );
  }
  deleteGrant(targetId: string, grantee: string) {
    return this.tables.grants.delete(grantKey(targetId, grantee));
  }

  getTask(id: string) {
    const row = this.tables.tasks.get(id);
    return row && copy(row);
  }
  listTasks(options: ListTasksOptions) {
    return [...this.tables.tasks.values()]
      .filter(
        (task) =>
          (options.status === undefined || task.status === options.status) &&
          (options.dispatchTargetId === undefined ||
            task.dispatchTargetId === options.dispatchTargetId) &&
          (options.createdByAgentConnectionId === undefined ||
            task.createdByAgentConnectionId === options.createdByAgentConnectionId),
      )
      .sort((a, b) => byTime(b.createdAt, a.createdAt))
      .slice(0, options.limit ?? 50)
      .map(copy);
  }
  listOverdueTasks(now: Date, limit: number) {
    return [...this.tables.tasks.values()]
      .filter(
        (task) => isOpenStatus(task.status) && task.deadlineAt !== null && task.deadlineAt < now,
      )
      .sort((a, b) => byTime(a.deadlineAt!, b.deadlineAt!))
      .slice(0, limit)
      .map(copy);
  }
  insertTask(task: HandoffTask) {
    this.tables.tasks.set(task.id, copy(task));
  }
  updateTask(task: HandoffTask) {
    this.tables.tasks.set(task.id, copy(task));
  }

  insertFireAttempt(attempt: HandoffFireAttempt) {
    this.tables.attempts.set(attempt.id, copy(attempt));
  }
  updateFireAttempt(attempt: HandoffFireAttempt) {
    this.tables.attempts.set(attempt.id, copy(attempt));
  }
  listFireAttempts(taskId: string) {
    return [...this.tables.attempts.values()]
      .filter((attempt) => attempt.dispatchTaskId === taskId)
      .map(copy)
      .sort((a, b) => byTime(a.attemptedAt, b.attemptedAt));
  }

  getWebhook(agentConnectionId: string) {
    const row = this.tables.webhooks.get(agentConnectionId);
    return row && copy(row);
  }
  listWebhooks() {
    return [...this.tables.webhooks.values()].map(copy);
  }
  upsertWebhook(webhook: HandoffResultWebhook) {
    this.tables.webhooks.set(webhook.agentConnectionId, copy(webhook));
  }
  deleteWebhook(agentConnectionId: string) {
    return this.tables.webhooks.delete(agentConnectionId);
  }

  getDelivery(id: string) {
    const row = this.tables.deliveries.get(id);
    return row && copy(row);
  }
  findDelivery(dispatchTaskId: string, event: string) {
    const row = [...this.tables.deliveries.values()].find(
      (delivery) => delivery.dispatchTaskId === dispatchTaskId && delivery.event === event,
    );
    return row && copy(row);
  }
  listDeliveries(options: { dispatchTaskId?: string }) {
    return [...this.tables.deliveries.values()]
      .filter(
        (delivery) =>
          options.dispatchTaskId === undefined ||
          delivery.dispatchTaskId === options.dispatchTaskId,
      )
      .map(copy)
      .sort((a, b) => byTime(a.createdAt, b.createdAt));
  }
  listDueDeliveries(now: Date, limit: number) {
    return [...this.tables.deliveries.values()]
      .filter((delivery) => delivery.status === 'pending' && delivery.nextAttemptAt <= now)
      .sort((a, b) => byTime(a.nextAttemptAt, b.nextAttemptAt))
      .slice(0, limit)
      .map(copy);
  }
  insertDelivery(delivery: HandoffDelivery) {
    this.tables.deliveries.set(delivery.id, copy(delivery));
  }
  updateDelivery(delivery: HandoffDelivery) {
    this.tables.deliveries.set(delivery.id, copy(delivery));
  }
  deletePendingDeliveries(agentConnectionId: string) {
    for (const [key, delivery] of this.tables.deliveries) {
      if (delivery.agentConnectionId === agentConnectionId && delivery.status === 'pending') {
        this.tables.deliveries.delete(key);
      }
    }
  }

  close() {}
}

export class InMemoryHandoffStore extends LocalHandoffStore {
  constructor(options: LocalHandoffStoreOptions = {}) {
    super(new InMemoryBackend(), options);
  }
}
