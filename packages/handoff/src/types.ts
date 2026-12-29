/**
 * Agent Handoff records and states. Field names and status values match the
 * hosted Unisoul service, so a hosted store can implement `HandoffStore`
 * without renaming anything.
 */

/** Ids of the local install's one workspace. A hosted store uses real workspace ids. */
export const LOCAL_WORKSPACE_ID = '00000000-0000-0000-0000-000000000000';

export const HANDOFF_PROVIDERS = ['claude_code_routine', 'signed_webhook'] as const;
export type HandoffProvider = (typeof HANDOFF_PROVIDERS)[number];

export const HANDOFF_CREDENTIAL_STATUSES = ['active', 'reauth_required', 'revoked'] as const;
export type HandoffCredentialStatus = (typeof HANDOFF_CREDENTIAL_STATUSES)[number];

/**
 * The task lifecycle:
 *
 *     draft -> approved -> claimed -> fired -> running -> succeeded | failed | timed_out
 *                                  \-> fire_unknown ----/
 *                                  \-> failed (the provider refused the fire)
 *
 * `fire_unknown` means the fire request may or may not have reached the
 * provider. It is never fired again; it can still be reported or time out.
 */
export const HANDOFF_TASK_STATUSES = [
  'draft',
  'approved',
  'claimed',
  'fired',
  'running',
  'succeeded',
  'failed',
  'timed_out',
  'fire_unknown',
] as const;
export type HandoffTaskStatus = (typeof HANDOFF_TASK_STATUSES)[number];

/** Statuses a task may be reported or timed out from. */
export const HANDOFF_TASK_OPEN_STATUSES = ['claimed', 'fired', 'running', 'fire_unknown'] as const;
export type HandoffTaskOpenStatus = (typeof HANDOFF_TASK_OPEN_STATUSES)[number];

export const HANDOFF_TASK_TERMINAL_STATUSES = ['succeeded', 'failed', 'timed_out'] as const;
export type HandoffTaskTerminalStatus = (typeof HANDOFF_TASK_TERMINAL_STATUSES)[number];

export const HANDOFF_FIRE_OUTCOMES = [
  'reserved',
  'accepted',
  'provider_error',
  'fire_unknown',
] as const;
export type HandoffFireOutcome = (typeof HANDOFF_FIRE_OUTCOMES)[number];

export const HANDOFF_DELIVERY_STATUSES = ['pending', 'delivered', 'failed'] as const;
export type HandoffDeliveryStatus = (typeof HANDOFF_DELIVERY_STATUSES)[number];

/** How long a fired task has to report before it times out. */
export const HANDOFF_RUN_DEADLINE_MS = 2 * 60 * 60_000;
/** Deadline stamped at claim, so a fire that never finishes still times out. */
export const HANDOFF_CLAIM_DEADLINE_MS = 15 * 60_000;
/** How long a claimed webhook delivery is held before it can be claimed again. */
export const HANDOFF_DELIVERY_LEASE_MS = 2 * 60_000;

export const HANDOFF_LIMITS = {
  titleMax: 200,
  instructionsMax: 20_000,
  summaryMax: 8_000,
  failureReasonMax: 500,
  urlMax: 2_048,
  agentIdMax: 200,
} as const;

/**
 * Something an Agent can hand work to. `agentConnectionId` is the runner: the
 * only Agent that may read and report its tasks. Never carries the token.
 */
export interface HandoffTarget {
  id: string;
  workspaceId: string;
  /** The runner Agent. Locally, any stable name (for example `nightly-routine`). */
  agentConnectionId: string;
  provider: HandoffProvider;
  fireUrl: string;
  /** Optional display name for the runner. */
  name: string | null;
  /** Optional short handle a caller can name the target by, for example `cody`. */
  slug?: string | null;
  /** The runner's Agent profile (a named bot under one Agent), when the target wakes one. */
  agentProfileId?: string | null;
  /** That profile's slug, sent to the runner as `profile_slug` in the wake payload. */
  profileSlug?: string | null;
  credentialStatus: HandoffCredentialStatus;
  /**
   * The person who added the target, when the store records people (a
   * hosted store does). Local stores leave it out.
   */
  createdByUserId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * What a caller may see of a target it is granted: enough to name it, never
 * its fire URL, token or secret.
 */
export interface GrantedTargetSummary {
  target_id: string;
  name: string | null;
  slug: string | null;
  provider: HandoffProvider;
  /** Left out when the target has no Agent profile. */
  profile_slug?: string | null;
}

/** A standing approval: this Agent may hand tasks to this target. Deny by default. */
export interface HandoffGrant {
  dispatchTargetId: string;
  granteeAgentConnectionId: string;
  /** The person who granted it, when the store records people. Local stores leave it out. */
  grantedByUserId?: string | null;
  createdAt: Date;
}

export interface HandoffTask {
  id: string;
  workspaceId: string;
  /** Null once the target is removed; the task history is kept. */
  dispatchTargetId: string | null;
  createdByAgentConnectionId: string | null;
  /**
   * The sender's Agent profile (a named bot under one Agent), when the store
   * supports profiles. Null or absent means the Agent itself. Local stores
   * leave it out.
   */
  agentProfileId?: string | null;
  /** The person who created the task, when the store records people. */
  createdByUserId?: string | null;
  title: string | null;
  instructions: string;
  status: HandoffTaskStatus;
  approvedAt: Date | null;
  /** The person who approved a draft. Null for a standing grant. Absent in local stores. */
  approvedByUserId?: string | null;
  claimedAt: Date | null;
  claimedByAgentConnectionId: string | null;
  firedAt: Date | null;
  providerSessionId: string | null;
  providerSessionUrl: string | null;
  deadlineAt: Date | null;
  /** `{ summary }` once reported. */
  result: Record<string, unknown> | null;
  resultPrUrl: string | null;
  reportedAt: Date | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface HandoffFireAttempt {
  id: string;
  workspaceId: string;
  dispatchTargetId: string | null;
  dispatchTaskId: string | null;
  callerAgentConnectionId: string | null;
  outcome: HandoffFireOutcome;
  attemptedAt: Date;
}

/** Where a waker Agent's results are sent. The signing secret lives in a `SecretStore`. */
export interface HandoffResultWebhook {
  agentConnectionId: string;
  workspaceId: string;
  url: string;
  lastDeliveryStatus: Exclude<HandoffDeliveryStatus, 'pending'> | null;
  lastDeliveryAt: Date | null;
  lastDeliveryHttpStatus: number | null;
  lastDeliveryEvent: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** One queued result webhook. `id` is the `X-Unisoul-Delivery` value, the same across retries. */
export interface HandoffDelivery {
  id: string;
  workspaceId: string;
  agentConnectionId: string;
  /** Null for a test event. */
  dispatchTaskId: string | null;
  /**
   * The Agent profile this delivery is for, when the store routes results
   * per profile. Absent in local stores.
   */
  agentProfileId?: string | null;
  event: string;
  status: HandoffDeliveryStatus;
  attempts: number;
  nextAttemptAt: Date;
  lastHttpStatus: number | null;
  lastError: string | null;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type HandoffDeliveryAttemptOutcome =
  | { kind: 'delivered'; httpStatus: number }
  | { kind: 'retryable'; httpStatus: number | null; error: string }
  | { kind: 'permanent'; httpStatus: number | null; error: string };

export type HandoffErrorCode =
  | 'invalid_params'
  | 'target_not_found'
  | 'task_not_found'
  | 'task_closed'
  | 'fire_url_not_allowed'
  | 'webhook_url_not_allowed'
  | 'store_closed';

/** A failure the caller can act on, with a stable code. Never carries a token or secret. */
export class HandoffError extends Error {
  readonly code: HandoffErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: HandoffErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'HandoffError';
    this.code = code;
    this.details = details;
  }
}

export function isHandoffError(error: unknown): error is HandoffError {
  return error instanceof HandoffError;
}

export function isOpenStatus(status: HandoffTaskStatus): status is HandoffTaskOpenStatus {
  return (HANDOFF_TASK_OPEN_STATUSES as readonly string[]).includes(status);
}

export function isTerminalStatus(status: HandoffTaskStatus): status is HandoffTaskTerminalStatus {
  return (HANDOFF_TASK_TERMINAL_STATUSES as readonly string[]).includes(status);
}
