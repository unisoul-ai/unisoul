/**
 * The storage contract for Agent Handoff. Every state change is one guarded,
 * atomic transition: it applies only from the expected status and returns
 * undefined (or `ok: false`) otherwise, so two processes on one store can
 * never both claim, fire or close the same task.
 *
 * Tokens and webhook signing secrets are not part of this interface. They
 * live in a `SecretStore`, so a store never holds a credential.
 */
import type {
  HandoffCredentialStatus,
  HandoffDelivery,
  HandoffDeliveryAttemptOutcome,
  HandoffFireAttempt,
  HandoffGrant,
  HandoffProvider,
  HandoffResultWebhook,
  HandoffTarget,
  HandoffTask,
  HandoffTaskStatus,
} from './types.js';

export interface CreateTargetInput {
  agentConnectionId: string;
  provider: HandoffProvider;
  fireUrl: string;
  name?: string | null;
  /** Short handle a caller can name the target by. */
  slug?: string | null;
  /** The runner's Agent profile, when the target wakes one on a shared connection. */
  agentProfileId?: string | null;
  profileSlug?: string | null;
  /** Kept by stores that record people. Local stores ignore it. */
  createdByUserId?: string | null;
  now?: Date;
}

export interface CreateTaskInput {
  dispatchTargetId: string;
  createdByAgentConnectionId: string | null;
  /** The sender's Agent profile. Kept by stores that support profiles; local stores ignore it. */
  agentProfileId?: string | null;
  /** Kept by stores that record people. Local stores ignore it. */
  createdByUserId?: string | null;
  title?: string | null;
  instructions: string;
  /** `approved` for a standing grant (the grant is the approval). Default `draft`. */
  status?: 'draft' | 'approved';
  now?: Date;
}

export type ClaimTaskResult =
  | { ok: true; task: HandoffTask }
  | {
      ok: false;
      reason: 'not_found' | 'not_approved' | 'target_missing' | 'not_granted' | 'already_claimed';
    }
  /**
   * A store that enforces fire caps (the local stores do not) refuses the
   * claim when a target or workspace has fired too often, in the same
   * transaction as the claim. The task stays `approved`.
   */
  | {
      ok: false;
      reason: 'rate_limited_target' | 'rate_limited_workspace';
      /** How long until one more fire fits under the cap. */
      retryAfterMs: number;
    };

/** Where a delivery goes and which Agent profile the payload names. */
export interface ResolvedDelivery {
  /** Null when there is nowhere to send it (the webhook was removed). */
  url: string | null;
  profile: { slug: string; name: string } | null;
}

/** How a claimed task leaves `claimed`. */
export type FinishClaimInput =
  | {
      status: 'fired';
      providerSessionId: string | null;
      providerSessionUrl: string | null;
      deadlineAt: Date;
    }
  | { status: 'fire_unknown'; failureReason: string | null; deadlineAt: Date }
  | { status: 'failed'; failureReason: string | null };

export interface ListTasksOptions {
  status?: HandoffTaskStatus;
  dispatchTargetId?: string;
  createdByAgentConnectionId?: string;
  limit?: number;
}

export interface HandoffStore {
  // Targets
  createTarget(input: CreateTargetInput): Promise<HandoffTarget>;
  getTarget(id: string): Promise<HandoffTarget | undefined>;
  listTargets(): Promise<HandoffTarget[]>;
  /**
   * Optional. The targets this Agent is granted. Without it, `HandoffService`
   * filters `listTargets()` with `isGranted()`.
   */
  listTargetsGrantedTo?(granteeAgentConnectionId: string): Promise<HandoffTarget[]>;
  /** Deletes the target and its grants. Tasks keep their history with a null target. */
  deleteTarget(id: string): Promise<boolean>;
  setTargetCredentialStatus(
    id: string,
    status: HandoffCredentialStatus,
  ): Promise<HandoffTarget | undefined>;

  // Grants (deny by default)
  /** Idempotent: a second grant keeps the first. `grantedByUserId` is kept by stores that record people. */
  grant(input: {
    targetId: string;
    granteeAgentConnectionId: string;
    grantedByUserId?: string | null;
  }): Promise<HandoffGrant>;
  revoke(input: { targetId: string; granteeAgentConnectionId: string }): Promise<boolean>;
  listGrants(targetId: string): Promise<HandoffGrant[]>;
  isGranted(targetId: string, granteeAgentConnectionId: string): Promise<boolean>;

  // Tasks
  /** Undefined when the target does not exist. */
  createTask(input: CreateTaskInput): Promise<HandoffTask | undefined>;
  getTask(id: string): Promise<HandoffTask | undefined>;
  /** Newest first. */
  listTasks(options?: ListTasksOptions): Promise<HandoffTask[]>;
  /**
   * Optional. True when `callerAgentConnectionId` created a task that is
   * still open (`HANDOFF_TASK_OPEN_STATUSES`) on any target run by
   * `runnerAgentConnectionId`. `HandoffService` uses it to refuse two Agents
   * waking each other in a loop; without it that check is skipped.
   */
  hasOpenTaskFromTo?(
    callerAgentConnectionId: string,
    runnerAgentConnectionId: string,
  ): Promise<boolean>;
  /** `draft` -> `approved`. `approvedByUserId` is kept by stores that record people. */
  approveTask(
    id: string,
    now?: Date,
    approvedByUserId?: string | null,
  ): Promise<HandoffTask | undefined>;
  /**
   * `approved` -> `claimed`, exactly once, with the grant checked in the same
   * transaction. Records one `reserved` fire attempt and a claim deadline.
   * Refusals write nothing.
   */
  claimTask(input: {
    taskId: string;
    callerAgentConnectionId: string;
    claimDeadlineAt: Date;
    now?: Date;
  }): Promise<ClaimTaskResult>;
  /**
   * `claimed` -> `fired` | `fire_unknown` | `failed`, and stamps the reserved
   * fire attempt with the outcome. A `failed` task queues its result webhook.
   */
  finishClaim(id: string, input: FinishClaimInput, now?: Date): Promise<HandoffTask | undefined>;
  /** `fired` -> `running`, when the runner first reads its task. */
  markRunning(id: string, now?: Date): Promise<HandoffTask | undefined>;
  /** From an open status to `succeeded` or `failed`, and queues the result webhook. */
  reportResult(input: {
    taskId: string;
    status: 'succeeded' | 'failed';
    result: Record<string, unknown> | null;
    prUrl: string | null;
    failureReason: string | null;
    now?: Date;
  }): Promise<HandoffTask | undefined>;
  /**
   * Optional. Fails the live (`fired` or `running`) task of a provider
   * session from a provider event, such as a Claude Code hook saying the run
   * stopped, and queues its result webhook. The session id matches in any of
   * its stored forms (see `providerSessionIdVariants`). Undefined when
   * nothing changed: an unknown session, a task already finished, or a replay.
   */
  failTaskFromProviderEvent?(input: {
    providerSessionId: string;
    failureReason: string;
    result: Record<string, unknown>;
    now?: Date;
  }): Promise<HandoffTask | undefined>;
  /** Times out open tasks past their deadline and queues their webhooks. Idempotent. */
  sweepTimedOut(input?: { now?: Date; limit?: number }): Promise<string[]>;
  /** Records why an `approved` task was refused before it was claimed. */
  noteRefusal(id: string, reason: string, now?: Date): Promise<boolean>;
  listFireAttempts(taskId: string): Promise<HandoffFireAttempt[]>;

  // Result webhooks and their delivery queue
  putResultWebhook(input: {
    agentConnectionId: string;
    url: string;
    now?: Date;
  }): Promise<HandoffResultWebhook>;
  /**
   * Optional, for a store that keeps the signing secret with the webhook row
   * (encrypted). When present, `HandoffService` saves the URL and the secret
   * in this one call and does not write the secret to its `SecretStore`. The
   * service's `SecretStore` must then read that secret back for deliveries,
   * through `getWebhookSecret` or `getDeliverySecret`.
   */
  saveResultWebhook?(input: {
    agentConnectionId: string;
    url: string;
    secret: string;
    /** Who made the change: the signed-in person or an Agent. */
    changedBy?: 'user' | 'agent';
    createdByUserId?: string | null;
    now?: Date;
  }): Promise<HandoffResultWebhook>;
  getResultWebhook(agentConnectionId: string): Promise<HandoffResultWebhook | undefined>;
  listResultWebhooks(): Promise<HandoffResultWebhook[]>;
  /** Removes the webhook and anything still queued for it. */
  deleteResultWebhook(agentConnectionId: string): Promise<boolean>;
  /** Queues one test event. Undefined when the Agent has no webhook. */
  enqueueTestDelivery(agentConnectionId: string, now?: Date): Promise<HandoffDelivery | undefined>;
  /**
   * Claims due deliveries: counts the attempt and pushes `nextAttemptAt` out
   * by the lease, so a process that stops mid-send does not lose one.
   */
  claimDueDeliveries(input: {
    now?: Date;
    limit?: number;
    leaseMs?: number;
  }): Promise<HandoffDelivery[]>;
  /** Records an attempt: delivered, retry later with backoff, or failed for good. */
  recordDeliveryAttempt(input: {
    delivery: HandoffDelivery;
    outcome: HandoffDeliveryAttemptOutcome;
    now?: Date;
  }): Promise<'delivered' | 'failed' | 'pending'>;
  listDeliveries(options?: { dispatchTaskId?: string }): Promise<HandoffDelivery[]>;
  /**
   * Optional. Where a delivery goes and which Agent profile its payload
   * names, for a store that routes results per profile. Without it a
   * delivery goes to its Agent's result webhook and names no profile.
   */
  resolveDelivery?(delivery: HandoffDelivery): Promise<ResolvedDelivery>;

  /** Release the store. Further calls fail. */
  close(): Promise<void>;
}
