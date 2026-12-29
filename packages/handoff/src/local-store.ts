/**
 * The rules of the local stores, over a row backend. Every method is one
 * backend transaction, so each transition is all-or-nothing.
 */
import { randomUUID } from 'node:crypto';
import {
  WEBHOOK_EVENT_TASK_FINISHED,
  WEBHOOK_EVENT_TEST,
  WEBHOOK_MAX_RETRIES,
  WEBHOOK_RETRY_BACKOFF_MS,
} from '@unisoul-ai/handoff-protocol';
import type { HandoffBackend } from './backend.js';
import { matchesProviderSession, providerSessionIdVariants } from './sessions.js';
import type {
  ClaimTaskResult,
  CreateTargetInput,
  CreateTaskInput,
  FinishClaimInput,
  HandoffStore,
  ListTasksOptions,
} from './store.js';
import {
  HANDOFF_DELIVERY_LEASE_MS,
  HANDOFF_TASK_OPEN_STATUSES,
  HandoffError,
  LOCAL_WORKSPACE_ID,
  isOpenStatus,
  isTerminalStatus,
  type HandoffCredentialStatus,
  type HandoffDelivery,
  type HandoffDeliveryAttemptOutcome,
  type HandoffFireAttempt,
  type HandoffFireOutcome,
  type HandoffGrant,
  type HandoffResultWebhook,
  type HandoffTarget,
  type HandoffTask,
} from './types.js';

export interface LocalHandoffStoreOptions {
  /** Id generator, for tests. Defaults to random UUIDs. */
  newId?: () => string;
  /** Workspace id written on every row. Defaults to LOCAL_WORKSPACE_ID. */
  workspaceId?: string;
}

/** Statuses a provider event may fail a task from: the provider started the run. */
const PROVIDER_EVENT_LIVE_STATUSES = ['fired', 'running'] as const;

const FIRE_OUTCOME: Record<FinishClaimInput['status'], HandoffFireOutcome> = {
  fired: 'accepted',
  fire_unknown: 'fire_unknown',
  failed: 'provider_error',
};

export class LocalHandoffStore implements HandoffStore {
  private closed = false;
  private readonly newId: () => string;
  private readonly workspaceId: string;

  constructor(
    protected readonly backend: HandoffBackend,
    options: LocalHandoffStoreOptions = {},
  ) {
    this.newId = options.newId ?? (() => randomUUID());
    this.workspaceId = options.workspaceId ?? LOCAL_WORKSPACE_ID;
  }

  private run<T>(fn: (backend: HandoffBackend) => T): Promise<T> {
    if (this.closed) {
      return Promise.reject(new HandoffError('store_closed', 'The handoff store is closed.'));
    }
    try {
      return Promise.resolve(this.backend.transaction(() => fn(this.backend)));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  // ---------------------------------------------------------------- targets

  createTarget(input: CreateTargetInput): Promise<HandoffTarget> {
    return this.run((backend) => {
      const now = input.now ?? new Date();
      const target: HandoffTarget = {
        id: this.newId(),
        workspaceId: this.workspaceId,
        agentConnectionId: input.agentConnectionId,
        provider: input.provider,
        fireUrl: input.fireUrl,
        name: input.name ?? null,
        slug: input.slug ?? null,
        agentProfileId: input.agentProfileId ?? null,
        profileSlug: input.profileSlug ?? null,
        credentialStatus: 'active',
        createdAt: now,
        updatedAt: now,
      };
      backend.insertTarget(target);
      return target;
    });
  }

  getTarget(id: string): Promise<HandoffTarget | undefined> {
    return this.run((backend) => backend.getTarget(id));
  }

  listTargets(): Promise<HandoffTarget[]> {
    return this.run((backend) => backend.listTargets());
  }

  listTargetsGrantedTo(granteeAgentConnectionId: string): Promise<HandoffTarget[]> {
    return this.run((backend) =>
      backend
        .listTargets()
        .filter((target) => backend.getGrant(target.id, granteeAgentConnectionId)),
    );
  }

  deleteTarget(id: string): Promise<boolean> {
    return this.run((backend) => backend.deleteTarget(id));
  }

  setTargetCredentialStatus(
    id: string,
    status: HandoffCredentialStatus,
  ): Promise<HandoffTarget | undefined> {
    return this.run((backend) => {
      const target = backend.getTarget(id);
      if (!target) return undefined;
      const updated = { ...target, credentialStatus: status, updatedAt: new Date() };
      backend.updateTarget(updated);
      return updated;
    });
  }

  // ----------------------------------------------------------------- grants

  /** `grantedByUserId` is not kept locally. */
  grant(input: {
    targetId: string;
    granteeAgentConnectionId: string;
    grantedByUserId?: string | null;
  }): Promise<HandoffGrant> {
    return this.run((backend) => {
      if (!backend.getTarget(input.targetId)) {
        throw new HandoffError('target_not_found', 'No handoff target with that id.');
      }
      const existing = backend.getGrant(input.targetId, input.granteeAgentConnectionId);
      if (existing) return existing;
      const grant: HandoffGrant = {
        dispatchTargetId: input.targetId,
        granteeAgentConnectionId: input.granteeAgentConnectionId,
        createdAt: new Date(),
      };
      backend.insertGrant(grant);
      return grant;
    });
  }

  revoke(input: { targetId: string; granteeAgentConnectionId: string }): Promise<boolean> {
    return this.run((backend) =>
      backend.deleteGrant(input.targetId, input.granteeAgentConnectionId),
    );
  }

  listGrants(targetId: string): Promise<HandoffGrant[]> {
    return this.run((backend) => backend.listGrants(targetId));
  }

  isGranted(targetId: string, granteeAgentConnectionId: string): Promise<boolean> {
    return this.run((backend) => Boolean(backend.getGrant(targetId, granteeAgentConnectionId)));
  }

  // ------------------------------------------------------------------ tasks

  createTask(input: CreateTaskInput): Promise<HandoffTask | undefined> {
    return this.run((backend) => {
      const target = backend.getTarget(input.dispatchTargetId);
      if (!target) return undefined;
      const now = input.now ?? new Date();
      const approved = input.status === 'approved';
      const task: HandoffTask = {
        id: this.newId(),
        workspaceId: target.workspaceId,
        dispatchTargetId: target.id,
        createdByAgentConnectionId: input.createdByAgentConnectionId,
        title: input.title ?? null,
        instructions: input.instructions,
        status: approved ? 'approved' : 'draft',
        approvedAt: approved ? now : null,
        claimedAt: null,
        claimedByAgentConnectionId: null,
        firedAt: null,
        providerSessionId: null,
        providerSessionUrl: null,
        deadlineAt: null,
        result: null,
        resultPrUrl: null,
        reportedAt: null,
        failureReason: null,
        createdAt: now,
        updatedAt: now,
      };
      backend.insertTask(task);
      return task;
    });
  }

  getTask(id: string): Promise<HandoffTask | undefined> {
    return this.run((backend) => backend.getTask(id));
  }

  listTasks(options: ListTasksOptions = {}): Promise<HandoffTask[]> {
    return this.run((backend) => backend.listTasks(options));
  }

  hasOpenTaskFromTo(
    callerAgentConnectionId: string,
    runnerAgentConnectionId: string,
  ): Promise<boolean> {
    return this.run((backend) =>
      backend
        .listTargets()
        .filter((target) => target.agentConnectionId === runnerAgentConnectionId)
        .some((target) =>
          HANDOFF_TASK_OPEN_STATUSES.some(
            (status) =>
              backend.listTasks({
                createdByAgentConnectionId: callerAgentConnectionId,
                dispatchTargetId: target.id,
                status,
                limit: 1,
              }).length > 0,
          ),
        ),
    );
  }

  /** `approvedByUserId` is not kept locally. */
  approveTask(
    id: string,
    now = new Date(),
    _approvedByUserId?: string | null,
  ): Promise<HandoffTask | undefined> {
    return this.run((backend) => {
      const task = backend.getTask(id);
      if (task?.status !== 'draft') return undefined;
      const updated: HandoffTask = { ...task, status: 'approved', approvedAt: now, updatedAt: now };
      backend.updateTask(updated);
      return updated;
    });
  }

  claimTask(input: {
    taskId: string;
    callerAgentConnectionId: string;
    claimDeadlineAt: Date;
    now?: Date;
  }): Promise<ClaimTaskResult> {
    return this.run((backend): ClaimTaskResult => {
      const task = backend.getTask(input.taskId);
      if (!task) return { ok: false, reason: 'not_found' };
      if (task.status === 'draft') return { ok: false, reason: 'not_approved' };
      if (task.status !== 'approved') return { ok: false, reason: 'already_claimed' };
      if (!task.dispatchTargetId || !backend.getTarget(task.dispatchTargetId)) {
        return { ok: false, reason: 'target_missing' };
      }
      if (!backend.getGrant(task.dispatchTargetId, input.callerAgentConnectionId)) {
        return { ok: false, reason: 'not_granted' };
      }
      const now = input.now ?? new Date();
      const claimed: HandoffTask = {
        ...task,
        status: 'claimed',
        claimedAt: now,
        claimedByAgentConnectionId: input.callerAgentConnectionId,
        deadlineAt: input.claimDeadlineAt,
        updatedAt: now,
      };
      backend.updateTask(claimed);
      backend.insertFireAttempt({
        id: this.newId(),
        workspaceId: task.workspaceId,
        dispatchTargetId: task.dispatchTargetId,
        dispatchTaskId: task.id,
        callerAgentConnectionId: input.callerAgentConnectionId,
        outcome: 'reserved',
        attemptedAt: now,
      });
      return { ok: true, task: claimed };
    });
  }

  finishClaim(
    id: string,
    input: FinishClaimInput,
    now = new Date(),
  ): Promise<HandoffTask | undefined> {
    return this.run((backend) => {
      const task = backend.getTask(id);
      if (task?.status !== 'claimed') return undefined;
      let updated: HandoffTask;
      switch (input.status) {
        case 'fired':
          updated = {
            ...task,
            status: 'fired',
            firedAt: now,
            providerSessionId: input.providerSessionId,
            providerSessionUrl: input.providerSessionUrl,
            deadlineAt: input.deadlineAt,
            updatedAt: now,
          };
          break;
        case 'fire_unknown':
          updated = {
            ...task,
            status: 'fire_unknown',
            failureReason: input.failureReason,
            deadlineAt: input.deadlineAt,
            updatedAt: now,
          };
          break;
        default:
          updated = {
            ...task,
            status: 'failed',
            failureReason: input.failureReason,
            updatedAt: now,
          };
      }
      backend.updateTask(updated);
      for (const attempt of backend.listFireAttempts(id)) {
        if (attempt.outcome === 'reserved') {
          backend.updateFireAttempt({ ...attempt, outcome: FIRE_OUTCOME[input.status] });
        }
      }
      this.enqueueFinished(backend, updated, now);
      return updated;
    });
  }

  markRunning(id: string, now = new Date()): Promise<HandoffTask | undefined> {
    return this.run((backend) => {
      const task = backend.getTask(id);
      if (task?.status !== 'fired') return undefined;
      const updated: HandoffTask = { ...task, status: 'running', updatedAt: now };
      backend.updateTask(updated);
      return updated;
    });
  }

  reportResult(input: {
    taskId: string;
    status: 'succeeded' | 'failed';
    result: Record<string, unknown> | null;
    prUrl: string | null;
    failureReason: string | null;
    now?: Date;
  }): Promise<HandoffTask | undefined> {
    return this.run((backend) => {
      const task = backend.getTask(input.taskId);
      if (!task || !isOpenStatus(task.status)) return undefined;
      const now = input.now ?? new Date();
      const updated: HandoffTask = {
        ...task,
        status: input.status,
        result: input.result,
        resultPrUrl: input.prUrl,
        failureReason: input.failureReason,
        reportedAt: now,
        updatedAt: now,
      };
      backend.updateTask(updated);
      this.enqueueFinished(backend, updated, now);
      return updated;
    });
  }

  failTaskFromProviderEvent(input: {
    providerSessionId: string;
    failureReason: string;
    result: Record<string, unknown>;
    now?: Date;
  }): Promise<HandoffTask | undefined> {
    const variants = providerSessionIdVariants(input.providerSessionId);
    if (variants.length === 0) return Promise.resolve(undefined);
    return this.run((backend) => {
      // The newest fire wins when one session somehow names two live tasks.
      const live = PROVIDER_EVENT_LIVE_STATUSES.flatMap((status) =>
        backend.listTasks({ status, limit: 10_000 }),
      )
        .filter((task) => matchesProviderSession(task, variants))
        .sort((a, b) => (b.firedAt?.getTime() ?? 0) - (a.firedAt?.getTime() ?? 0));
      const task = live[0];
      if (!task) return undefined;
      const now = input.now ?? new Date();
      const updated: HandoffTask = {
        ...task,
        status: 'failed',
        result: input.result,
        failureReason: input.failureReason,
        reportedAt: now,
        updatedAt: now,
      };
      backend.updateTask(updated);
      this.enqueueFinished(backend, updated, now);
      return updated;
    });
  }

  sweepTimedOut(input: { now?: Date; limit?: number } = {}): Promise<string[]> {
    return this.run((backend) => {
      const now = input.now ?? new Date();
      const ids: string[] = [];
      for (const task of backend.listOverdueTasks(now, input.limit ?? 500)) {
        const updated: HandoffTask = { ...task, status: 'timed_out', updatedAt: now };
        backend.updateTask(updated);
        this.enqueueFinished(backend, updated, now);
        ids.push(task.id);
      }
      return ids;
    });
  }

  noteRefusal(id: string, reason: string, now = new Date()): Promise<boolean> {
    return this.run((backend) => {
      const task = backend.getTask(id);
      if (task?.status !== 'approved') return false;
      backend.updateTask({ ...task, failureReason: reason, updatedAt: now });
      return true;
    });
  }

  listFireAttempts(taskId: string): Promise<HandoffFireAttempt[]> {
    return this.run((backend) => backend.listFireAttempts(taskId));
  }

  // ------------------------------------------------------- result webhooks

  /** Queues `dispatch_task.finished` once per task, when its waker has a webhook. */
  private enqueueFinished(backend: HandoffBackend, task: HandoffTask, now: Date): void {
    if (!isTerminalStatus(task.status) || !task.createdByAgentConnectionId) return;
    if (!backend.getWebhook(task.createdByAgentConnectionId)) return;
    if (backend.findDelivery(task.id, WEBHOOK_EVENT_TASK_FINISHED)) return;
    backend.insertDelivery(
      this.newDelivery(task.workspaceId, task.createdByAgentConnectionId, task.id, now),
    );
  }

  private newDelivery(
    workspaceId: string,
    agentConnectionId: string,
    dispatchTaskId: string | null,
    now: Date,
  ): HandoffDelivery {
    return {
      id: this.newId(),
      workspaceId,
      agentConnectionId,
      dispatchTaskId,
      event: dispatchTaskId ? WEBHOOK_EVENT_TASK_FINISHED : WEBHOOK_EVENT_TEST,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: now,
      lastHttpStatus: null,
      lastError: null,
      deliveredAt: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  putResultWebhook(input: {
    agentConnectionId: string;
    url: string;
    now?: Date;
  }): Promise<HandoffResultWebhook> {
    return this.run((backend) => {
      const now = input.now ?? new Date();
      const existing = backend.getWebhook(input.agentConnectionId);
      // Replacing clears the last delivery status: it described the old endpoint.
      const webhook: HandoffResultWebhook = {
        agentConnectionId: input.agentConnectionId,
        workspaceId: this.workspaceId,
        url: input.url,
        lastDeliveryStatus: null,
        lastDeliveryAt: null,
        lastDeliveryHttpStatus: null,
        lastDeliveryEvent: null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      backend.upsertWebhook(webhook);
      return webhook;
    });
  }

  getResultWebhook(agentConnectionId: string): Promise<HandoffResultWebhook | undefined> {
    return this.run((backend) => backend.getWebhook(agentConnectionId));
  }

  listResultWebhooks(): Promise<HandoffResultWebhook[]> {
    return this.run((backend) => backend.listWebhooks());
  }

  deleteResultWebhook(agentConnectionId: string): Promise<boolean> {
    return this.run((backend) => {
      backend.deletePendingDeliveries(agentConnectionId);
      return backend.deleteWebhook(agentConnectionId);
    });
  }

  enqueueTestDelivery(
    agentConnectionId: string,
    now = new Date(),
  ): Promise<HandoffDelivery | undefined> {
    return this.run((backend) => {
      const webhook = backend.getWebhook(agentConnectionId);
      if (!webhook) return undefined;
      const delivery = this.newDelivery(webhook.workspaceId, agentConnectionId, null, now);
      backend.insertDelivery(delivery);
      return delivery;
    });
  }

  claimDueDeliveries(input: {
    now?: Date;
    limit?: number;
    leaseMs?: number;
  }): Promise<HandoffDelivery[]> {
    return this.run((backend) => {
      const now = input.now ?? new Date();
      const lease = new Date(now.getTime() + (input.leaseMs ?? HANDOFF_DELIVERY_LEASE_MS));
      return backend.listDueDeliveries(now, input.limit ?? 50).map((delivery) => {
        const claimed: HandoffDelivery = {
          ...delivery,
          attempts: delivery.attempts + 1,
          nextAttemptAt: lease,
          updatedAt: now,
        };
        backend.updateDelivery(claimed);
        return claimed;
      });
    });
  }

  recordDeliveryAttempt(input: {
    delivery: HandoffDelivery;
    outcome: HandoffDeliveryAttemptOutcome;
    now?: Date;
  }): Promise<'delivered' | 'failed' | 'pending'> {
    return this.run((backend) => {
      const now = input.now ?? new Date();
      const { delivery, outcome } = input;
      const retriesUsed = delivery.attempts - 1;
      const willRetry = outcome.kind === 'retryable' && retriesUsed < WEBHOOK_MAX_RETRIES;
      const status = outcome.kind === 'delivered' ? 'delivered' : willRetry ? 'pending' : 'failed';
      const current = backend.getDelivery(delivery.id);
      if (current?.status !== 'pending') return current?.status ?? status;
      const backoff =
        WEBHOOK_RETRY_BACKOFF_MS[
          Math.min(Math.max(retriesUsed, 0), WEBHOOK_RETRY_BACKOFF_MS.length - 1)
        ]!;
      backend.updateDelivery({
        ...current,
        status,
        lastHttpStatus: outcome.httpStatus,
        lastError: outcome.kind === 'delivered' ? null : outcome.error,
        deliveredAt: outcome.kind === 'delivered' ? now : null,
        nextAttemptAt: willRetry ? new Date(now.getTime() + backoff) : current.nextAttemptAt,
        updatedAt: now,
      });
      const webhook = backend.getWebhook(delivery.agentConnectionId);
      if (webhook && status !== 'pending') {
        backend.upsertWebhook({
          ...webhook,
          lastDeliveryStatus: status,
          lastDeliveryAt: now,
          lastDeliveryHttpStatus: outcome.httpStatus,
          lastDeliveryEvent: delivery.event,
        });
      }
      return status;
    });
  }

  listDeliveries(options: { dispatchTaskId?: string } = {}): Promise<HandoffDelivery[]> {
    return this.run((backend) => backend.listDeliveries(options));
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.backend.close();
    }
    return Promise.resolve();
  }
}
