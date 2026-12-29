/**
 * Agent Handoff over a store and a secret store: add targets and grants,
 * dispatch (create, claim once, fire once), let the runner read and report,
 * time out overdue tasks and deliver result webhooks.
 *
 * The never-retry rule: a task is fired only from `approved`, through one
 * claim. Once claimed it never goes back to `approved`, so a `fire_unknown`
 * task (the provider may have started it) is never fired again.
 */
import {
  WEBHOOK_EVENT_TASK_FINISHED,
  WEBHOOK_SECRET_MIN_LENGTH,
  WEBHOOK_TIMEOUT_MS,
  buildTaskFinishedPayload,
  buildTestPayload,
  generateSecret,
  isWebhookEvent,
  signedHeaders,
  type TaskFinishedPayload,
} from '@unisoul-ai/handoff-protocol';
import { fireClaudeRoutine } from './providers/claude-routine.js';
import { fireSignedWebhook } from './providers/signed-webhook.js';
import { isTimeoutOrAbort, type FetchLike, type FireResult } from './providers/types.js';
import { redactSecrets, type SecretStore } from './secrets.js';
import type { HandoffStore, ResolvedDelivery } from './store.js';
import {
  HANDOFF_CLAIM_DEADLINE_MS,
  HANDOFF_LIMITS,
  HANDOFF_PROVIDERS,
  HANDOFF_RUN_DEADLINE_MS,
  HANDOFF_TASK_OPEN_STATUSES,
  HandoffError,
  isTerminalStatus,
  type GrantedTargetSummary,
  type HandoffDelivery,
  type HandoffDeliveryAttemptOutcome,
  type HandoffProvider,
  type HandoffResultWebhook,
  type HandoffTarget,
  type HandoffTask,
  type HandoffTaskStatus,
} from './types.js';
import type { FireOutcome } from './providers/types.js';
import { isAllowedFireUrl, isAllowedWebhookUrl, isHttpsUrl } from './urls.js';

/** Refused before any request reached the provider. Nothing was fired. */
export type DispatchRefusalReason =
  | 'not_found'
  | 'target_missing'
  | 'not_granted'
  | 'no_token'
  | 'reauth_required'
  | 'revoked'
  | 'provider_unsupported'
  | 'not_approved'
  | 'already_claimed'
  /** `target` matches several granted targets; `choices` lists them. Pass one's id. */
  | 'ambiguous_target'
  /** The target wakes the caller itself. No task was created. */
  | 'self_dispatch_not_allowed'
  /** The target's Agent is waiting on an open task it sent this caller. No task was created. */
  | 'ping_loop_detected'
  /** A URL policy refused the target's fire URL. Nothing was sent; the task stays approved. */
  | 'fire_url_not_allowed'
  /** Only from a store that enforces fire caps. The task stays approved; try after `retryAfterMs`. */
  | 'rate_limited_target'
  | 'rate_limited_workspace';

export type DispatchOutcome = FireResult['outcome'] | 'token_unavailable';

export interface DispatchCallResult {
  taskId: string | null;
  status: HandoffTaskStatus | null;
  /** True only when a request was sent to the provider. */
  fired: boolean;
  reason?: DispatchRefusalReason;
  /** With a `rate_limited_*` reason: how long until one more fire fits under the cap. */
  retryAfterMs?: number;
  /** With `ambiguous_target`: the granted targets that matched. */
  choices?: GrantedTargetSummary[];
  outcome?: DispatchOutcome;
  providerSessionUrl?: string | null;
}

export type ResolveTargetResult =
  | { ok: true; target: HandoffTarget }
  | { ok: false; reason: 'not_granted' }
  | { ok: false; reason: 'ambiguous_target'; choices: GrantedTargetSummary[] };

/**
 * A URL policy's answer. `false`, or `ok: false` with an optional problem
 * code and a message to show the caller, refuses the URL.
 *
 * `retryable: true` says the URL could not be checked just now (for example
 * its host did not resolve), not that it is bad. It changes only result
 * deliveries: the attempt is retried with backoff (`network_error`) instead
 * of failing for good, until its retries run out (then it fails as
 * `network_error`). Everywhere else it is still a refusal.
 */
export type HandoffUrlVerdict =
  boolean | { ok: true } | { ok: false; problem?: string; message?: string; retryable?: boolean };

/**
 * Extra URL rules on top of the built-in ones. A policy can only refuse a URL
 * the built-in rules allow, never allow one they refuse. A hosted service
 * passes its public-address check here. A policy that throws refuses.
 *
 * A policy checks the URL, not the connection: `fetch` resolves the host
 * again. To guard against DNS rebinding, also pass a `fetchImpl` that checks
 * the address it connects to.
 */
export interface HandoffUrlPolicy {
  /**
   * Checked when a target is added and again before every fire. At fire time
   * a refusal comes before the claim: the task stays approved and nothing is
   * sent.
   */
  fireUrl?: (input: {
    provider: HandoffProvider;
    url: string;
  }) => HandoffUrlVerdict | Promise<HandoffUrlVerdict>;
  /** Checked when a result webhook is set and again before every delivery. */
  webhookUrl?: (url: string) => HandoffUrlVerdict | Promise<HandoffUrlVerdict>;
}

interface DispatchEventBase {
  /** The caller's request id, when it gave one. */
  requestId: string | null;
  workspaceId: string;
  callerAgentConnectionId: string;
  targetId: string | null;
  taskId: string | null;
  /** Whether the caller's grant was checked and held. */
  granted: boolean;
}

/**
 * What happened to one dispatch, for an audit trail. Ids and outcome classes
 * only: never a token, secret, URL, title or instructions. Not emitted when
 * neither the task nor the target exists (nothing to attribute it to).
 */
export type HandoffEvent =
  | (DispatchEventBase & {
      type: 'dispatch_refused';
      reason: DispatchRefusalReason;
      retryAfterMs?: number;
    })
  | (DispatchEventBase & {
      type: 'dispatch_attempted';
      outcome: FireOutcome;
      /** False only when the fire URL was refused before any request was sent. */
      fired: boolean;
      httpStatus: number | null;
    });

/**
 * One result webhook delivery attempt, for structured logs. Ids, the HTTP
 * status and the outcome class only: never the URL, the secret, the body or
 * the response.
 */
export interface HandoffDeliveryEvent {
  type: 'delivery_attempted';
  deliveryId: string;
  workspaceId: string;
  agentConnectionId: string;
  agentProfileId: string | null;
  /** Null for a test event. */
  taskId: string | null;
  event: string;
  /** Attempts recorded before this one, as the claim returned them. */
  attempt: number;
  httpStatus: number | null;
  /** `delivered`, or the error class (`network_error`, `http_5xx`, `url_not_allowed`, ...). */
  outcome: string;
  /** The delivery's status after this attempt; `pending` means it will be retried. */
  status: 'delivered' | 'failed' | 'pending';
}

interface DispatchContext {
  requestId: string | null;
  workspaceId: string;
  caller: string;
  targetId: string | null;
  task: HandoffTask | null;
  granted: boolean;
}

export interface HandoffServiceOptions {
  store: HandoffStore;
  secrets: SecretStore;
  fetchImpl?: FetchLike;
  now?: () => Date;
  fireTimeoutMs?: number;
  webhookTimeoutMs?: number;
  /** Diagnostics: ids, statuses and outcome classes only. Never a token, secret, URL or body. */
  log?: (line: string) => void;
  /** Extra URL rules, for example a public-address check. Can only tighten the built-in rules. */
  urlPolicy?: HandoffUrlPolicy;
  /**
   * Called once per dispatch outcome, for an audit trail. Awaited; an error
   * it throws is logged and ignored, so it never changes the outcome. A
   * dispatch with the `taskId` of a task past `approved` only reports its
   * status and emits nothing.
   */
  onEvent?: (event: HandoffEvent) => void | Promise<void>;
  /**
   * Called once per result webhook delivery attempt in `deliverResults`, for
   * structured logs. Awaited for up to a second, then left to finish on its
   * own, so it should return quickly; an error it throws is logged and ignored.
   */
  onDeliveryAttempt?: (event: HandoffDeliveryEvent) => void | Promise<void>;
}

/** How long `deliverResults` waits for `onDeliveryAttempt` before moving on. */
const DELIVERY_EVENT_WAIT_MS = 1_000;

const RECORDED_REFUSALS: ReadonlySet<DispatchRefusalReason> = new Set([
  'fire_url_not_allowed',
  'rate_limited_target',
  'rate_limited_workspace',
  'reauth_required',
  'revoked',
  'no_token',
  'provider_unsupported',
]);

/** A delay from a store, as a whole number of milliseconds, never negative. */
function safeDelay(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.ceil(value)) : 0;
}

function invalid(message: string, field?: string): HandoffError {
  return new HandoffError('invalid_params', message, field ? { field } : {});
}

/** A caller-supplied signing secret: one line, no spaces, at least the minimum length. */
function signingSecret(value: string | undefined, hint = ''): string {
  const secret = value?.trim() ?? '';
  if (secret.length < WEBHOOK_SECRET_MIN_LENGTH || /\s/.test(secret)) {
    throw invalid(
      `A signing secret must be at least ${WEBHOOK_SECRET_MIN_LENGTH} characters with no spaces.${hint}`,
      'secret',
    );
  }
  return secret;
}

function optionalText(value: unknown, max: number, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max) {
    throw invalid(`${field} must be text of at most ${max} characters.`, field);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** An allowlist of fields, so a fire URL can never leak through a summary. */
function targetSummary(target: HandoffTarget): GrantedTargetSummary {
  return {
    target_id: target.id,
    name: target.name,
    slug: target.slug ?? null,
    provider: target.provider,
    ...(target.profileSlug ? { profile_slug: target.profileSlug } : {}),
  };
}

function agentId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > HANDOFF_LIMITS.agentIdMax) {
    throw invalid(
      `${field} must be a non-empty Agent name of at most ${HANDOFF_LIMITS.agentIdMax} characters.`,
      field,
    );
  }
  return value.trim();
}

export class HandoffService {
  readonly store: HandoffStore;
  readonly secrets: SecretStore;
  private readonly options: HandoffServiceOptions;

  constructor(options: HandoffServiceOptions) {
    this.options = options;
    this.store = options.store;
    this.secrets = options.secrets;
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private log(line: string): void {
    this.options.log?.(line);
  }

  private async emit(event: HandoffEvent): Promise<void> {
    if (!this.options.onEvent) return;
    try {
      await this.options.onEvent(event);
    } catch {
      this.log(`handoff.event_failed type=${event.type} task=${event.taskId ?? '-'}`);
    }
  }

  /**
   * Runs the delivery hook, waiting at most {@link DELIVERY_EVENT_WAIT_MS}.
   * The rows of one claim share a lease, so a slow hook must not hold up the
   * rows after it; a hook still running after the wait carries on unwatched.
   */
  private async emitDelivery(event: HandoffDeliveryEvent): Promise<void> {
    const hook = this.options.onDeliveryAttempt;
    if (!hook) return;
    const failed = () =>
      this.log(`handoff.event_failed type=${event.type} delivery=${event.deliveryId}`);
    let running: Promise<void>;
    try {
      running = Promise.resolve(hook(event)).catch(failed);
    } catch {
      failed();
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<'slow'>((resolve) => {
      timer = setTimeout(() => resolve('slow'), DELIVERY_EVENT_WAIT_MS);
      timer.unref?.();
    });
    const result = await Promise.race([running.then(() => 'done' as const), waited]);
    clearTimeout(timer);
    if (result === 'slow') {
      this.log(`handoff.event_slow type=${event.type} delivery=${event.deliveryId}`);
    }
  }

  /** Runs a URL policy. Anything but a clear yes refuses, including a throw. */
  private async policyAllows(
    check: (() => HandoffUrlVerdict | Promise<HandoffUrlVerdict>) | undefined,
  ): Promise<
    { ok: true } | { ok: false; problem?: string; message?: string; retryable?: boolean }
  > {
    if (!check) return { ok: true };
    let verdict: HandoffUrlVerdict;
    try {
      verdict = await check();
    } catch {
      return { ok: false, problem: 'policy_error' };
    }
    if (verdict === true) return { ok: true };
    if (verdict === false) return { ok: false };
    if (verdict.ok) return { ok: true };
    return verdict;
  }

  private fireUrlPolicy(provider: HandoffProvider, url: string) {
    const policy = this.options.urlPolicy?.fireUrl;
    return this.policyAllows(policy && (() => policy({ provider, url })));
  }

  private webhookUrlPolicy(url: string) {
    const policy = this.options.urlPolicy?.webhookUrl;
    return this.policyAllows(policy && (() => policy(url)));
  }

  // ---------------------------------------------------------------- targets

  /**
   * Adds a target. A Claude Code routine needs its fire URL and the routine
   * token. A signed webhook gets a new signing secret unless one is given;
   * it is returned once, here, and never again.
   */
  async addTarget(input: {
    agentConnectionId: string;
    provider: HandoffProvider;
    fireUrl: string;
    name?: string | null;
    /** Short handle a caller can name the target by, for example `cody`. */
    slug?: string | null;
    /** The runner's Agent profile, when the target wakes one on a shared connection. */
    agentProfileId?: string | null;
    profileSlug?: string | null;
    token?: string;
    secret?: string;
    /** Kept by stores that record people. */
    createdByUserId?: string | null;
  }): Promise<{ target: HandoffTarget; secret?: string }> {
    const runner = agentId(input.agentConnectionId, 'agent');
    if (!(HANDOFF_PROVIDERS as readonly string[]).includes(input.provider)) {
      throw invalid(`provider must be one of: ${HANDOFF_PROVIDERS.join(', ')}.`, 'provider');
    }
    if (!isAllowedFireUrl(input.provider, input.fireUrl)) {
      throw new HandoffError(
        'fire_url_not_allowed',
        input.provider === 'claude_code_routine'
          ? 'A Claude Code routine fire URL looks like https://api.anthropic.com/v1/claude_code/routines/trig_.../fire.'
          : 'A webhook URL must be https://, or http:// to this machine (localhost).',
      );
    }
    const policy = await this.fireUrlPolicy(input.provider, input.fireUrl);
    if (!policy.ok) {
      throw new HandoffError(
        'fire_url_not_allowed',
        policy.message ?? 'That fire URL is not allowed here.',
        policy.problem ? { problem: policy.problem } : {},
      );
    }
    const name = optionalText(input.name, HANDOFF_LIMITS.titleMax, 'name');
    const slug = optionalText(input.slug, HANDOFF_LIMITS.titleMax, 'slug');
    const agentProfileId = optionalText(
      input.agentProfileId,
      HANDOFF_LIMITS.agentIdMax,
      'agentProfileId',
    );
    const profileSlug = optionalText(input.profileSlug, HANDOFF_LIMITS.titleMax, 'profileSlug');
    let secret: string | undefined;
    let credential: string | undefined;
    let generated = false;
    if (input.provider === 'claude_code_routine') {
      credential = input.token?.trim();
      if (!credential)
        throw invalid('A Claude Code routine target needs its routine token.', 'token');
    } else {
      // A blank secret counts as none given, as before.
      generated = !input.secret?.trim();
      secret = generated
        ? generateSecret()
        : signingSecret(input.secret, ' Leave it out to get a generated one.');
      credential = secret;
    }
    const target = await this.store.createTarget({
      agentConnectionId: runner,
      provider: input.provider,
      fireUrl: input.fireUrl,
      name,
      ...(slug !== null ? { slug } : {}),
      ...(agentProfileId !== null ? { agentProfileId } : {}),
      ...(profileSlug !== null ? { profileSlug } : {}),
      ...(input.createdByUserId !== undefined ? { createdByUserId: input.createdByUserId } : {}),
      now: this.now(),
    });
    await this.secrets.setTargetToken(target.id, credential);
    return generated ? { target, secret } : { target };
  }

  /** Replaces a target's token or secret and sets it active again. */
  async setTargetToken(targetId: string, token: string): Promise<HandoffTarget> {
    const target = await this.store.getTarget(targetId);
    if (!target) throw new HandoffError('target_not_found', 'No handoff target with that id.');
    if (!token.trim()) throw invalid('The token is empty.', 'token');
    const credential = target.provider === 'signed_webhook' ? signingSecret(token) : token.trim();
    await this.secrets.setTargetToken(targetId, credential);
    return (await this.store.setTargetCredentialStatus(targetId, 'active')) ?? target;
  }

  /** Removes the target, its grants and its token. Task history stays. */
  async removeTarget(targetId: string): Promise<boolean> {
    const removed = await this.store.deleteTarget(targetId);
    await this.secrets.deleteTargetToken(targetId);
    return removed;
  }

  /** Lets `grantee` hand tasks to the target. `grantedByUserId` is kept by stores that record people. */
  async grant(
    targetId: string,
    grantee: string,
    options: { grantedByUserId?: string | null } = {},
  ) {
    return this.store.grant({
      targetId,
      granteeAgentConnectionId: agentId(grantee, 'agent'),
      ...(options.grantedByUserId !== undefined
        ? { grantedByUserId: options.grantedByUserId }
        : {}),
    });
  }

  /**
   * A person approves a draft task, so it can be fired with `dispatch` and
   * its `taskId`. Undefined when the task is not a draft.
   */
  async approve(
    taskId: string,
    options: { approvedByUserId?: string | null } = {},
  ): Promise<HandoffTask | undefined> {
    return this.store.approveTask(taskId, this.now(), options.approvedByUserId ?? null);
  }

  async revoke(targetId: string, grantee: string) {
    return this.store.revoke({ targetId, granteeAgentConnectionId: agentId(grantee, 'agent') });
  }

  // ------------------------------------------------------- target resolution

  private async targetsGrantedTo(caller: string): Promise<HandoffTarget[]> {
    if (this.store.listTargetsGrantedTo) return this.store.listTargetsGrantedTo(caller);
    const granted: HandoffTarget[] = [];
    for (const target of await this.store.listTargets()) {
      if (await this.store.isGranted(target.id, caller)) granted.push(target);
    }
    return granted;
  }

  /** The targets this Agent may hand tasks to. Never a fire URL, token or secret. */
  async listTargetsForCaller(callerAgentConnectionId: string): Promise<GrantedTargetSummary[]> {
    const caller = agentId(callerAgentConnectionId, 'caller');
    return (await this.targetsGrantedTo(caller)).map(targetSummary);
  }

  /**
   * Finds a target by exact id, else slug, else name (slug and name ignore
   * case). The first step with a match wins. Searches only the caller's
   * granted targets, so a target it is not granted reads the same as one
   * that does not exist.
   */
  async resolveTargetForCaller(
    callerAgentConnectionId: string,
    ref: string,
  ): Promise<ResolveTargetResult> {
    const caller = agentId(callerAgentConnectionId, 'caller');
    const wanted = ref.trim();
    if (!wanted) return { ok: false, reason: 'not_granted' };
    const granted = await this.targetsGrantedTo(caller);
    const folded = wanted.toLowerCase();
    const same = (value: string | null | undefined) => value?.trim().toLowerCase() === folded;
    const steps: ((target: HandoffTarget) => boolean)[] = [
      (target) => target.id === wanted,
      (target) => same(target.slug),
      (target) => same(target.name),
    ];
    for (const step of steps) {
      const matches = granted.filter(step);
      if (matches.length === 1) return { ok: true, target: matches[0]! };
      if (matches.length > 1) {
        return { ok: false, reason: 'ambiguous_target', choices: matches.map(targetSummary) };
      }
    }
    return { ok: false, reason: 'not_granted' };
  }

  // --------------------------------------------------------------- dispatch

  /**
   * Whether the target's Agent already has an open task aimed at the caller,
   * so waking it back would start an A <-> B loop. A chain (A -> B -> C) is
   * fine: C has nothing open aimed at B.
   */
  private async isPingLoop(
    caller: string,
    callerProfileId: string | null,
    target: HandoffTarget,
  ): Promise<boolean> {
    if (target.agentConnectionId !== caller) {
      return (await this.store.hasOpenTaskFromTo?.(target.agentConnectionId, caller)) ?? false;
    }
    // Two profiles on one connection. The connection alone cannot tell a task
    // back from another task in the same direction, so compare the profiles.
    // A store that does not keep the sender's profile (undefined) cannot tell.
    const runnerProfileId = target.agentProfileId ?? null;
    for (const status of HANDOFF_TASK_OPEN_STATUSES) {
      const open = await this.store.listTasks({
        createdByAgentConnectionId: caller,
        status,
        limit: 200,
      });
      for (const task of open) {
        if (task.agentProfileId !== runnerProfileId || !task.dispatchTargetId) continue;
        const aimedAt = await this.store.getTarget(task.dispatchTargetId);
        if (
          aimedAt?.agentConnectionId === caller &&
          (aimedAt.agentProfileId ?? null) === callerProfileId
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private async refuse(
    ctx: DispatchContext | null,
    reason: DispatchRefusalReason,
    retryAfterMs?: number,
  ): Promise<DispatchCallResult> {
    const task = ctx?.task ?? null;
    if (task && RECORDED_REFUSALS.has(reason)) {
      // The task stays approved; record why. Only an approved task is touched.
      await this.store.noteRefusal(task.id, reason, this.now());
    }
    this.log(`handoff.refused task=${task?.id ?? '-'} reason=${reason}`);
    if (ctx) {
      await this.emit({
        type: 'dispatch_refused',
        requestId: ctx.requestId,
        workspaceId: ctx.workspaceId,
        callerAgentConnectionId: ctx.caller,
        targetId: ctx.targetId,
        taskId: task?.id ?? null,
        granted: ctx.granted,
        reason,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      });
    }
    return {
      taskId: task?.id ?? null,
      status: task ? ((await this.store.getTask(task.id))?.status ?? null) : null,
      fired: false,
      reason,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  /**
   * Hands a task to a target: `targetId`, or `target` with its name, slug or
   * id (see `resolveTargetForCaller`; `targetId` wins when both are given).
   * Without `taskId`: the caller's grant is the approval, so the task is
   * created approved and fired in this call. No grant means no task, and
   * neither does a target that wakes the caller itself
   * (`self_dispatch_not_allowed`) or whose Agent has an open task aimed at
   * the caller (`ping_loop_detected`). With `taskId`: an approved task that was refused
   * before firing is tried again; any later status is only reported back.
   *
   * `agentProfileId` and `createdByUserId` are kept on a new task by stores
   * that support them. `requestId` is passed through to `onEvent`.
   */
  async dispatch(input: {
    callerAgentConnectionId: string;
    targetId?: string | null;
    /** The target's name, slug or id. Used when `targetId` is not given. */
    target?: string | null;
    title?: unknown;
    instructions?: unknown;
    taskId?: string | null;
    agentProfileId?: string | null;
    createdByUserId?: string | null;
    requestId?: string | null;
  }): Promise<DispatchCallResult> {
    const caller = agentId(input.callerAgentConnectionId, 'caller');
    const requestId = input.requestId ?? null;
    const title = optionalText(input.title, HANDOFF_LIMITS.titleMax, 'title');
    const instructions = optionalText(
      input.instructions,
      HANDOFF_LIMITS.instructionsMax,
      'instructions',
    );
    let targetId = input.targetId ?? null;
    if (targetId === null) {
      if (typeof input.target !== 'string' || !input.target.trim()) {
        throw invalid('Pass target_id, or target with a name, slug or id.', 'target');
      }
      const resolved = await this.resolveTargetForCaller(caller, input.target);
      if (!resolved.ok) {
        const refused = await this.refuse(null, resolved.reason);
        return 'choices' in resolved ? { ...refused, choices: resolved.choices } : refused;
      }
      targetId = resolved.target.id;
    }
    const target = await this.store.getTarget(targetId);

    if (input.taskId) {
      const task = await this.store.getTask(input.taskId);
      const matches = task?.dispatchTargetId === targetId;
      if (task && matches && task.status === 'approved') {
        return this.fire(task.id, caller, requestId);
      }
      // An unknown target reads as "no grant", so ids cannot be probed.
      if (!target || !(await this.store.isGranted(target.id, caller))) {
        return { taskId: null, status: null, fired: false, reason: 'not_granted' };
      }
      if (!task || !matches) {
        throw new HandoffError('task_not_found', 'No task with that id for this target.');
      }
      // Any status past approved: report it. Never fire again (fire_unknown included).
      return { taskId: task.id, status: task.status, fired: false };
    }

    // An unknown target reads as "no grant", and records nothing.
    if (!target) return this.refuse(null, 'not_granted');
    const ctx: DispatchContext = {
      requestId,
      workspaceId: target.workspaceId,
      caller,
      targetId: target.id,
      task: null,
      granted: false,
    };
    if (!(await this.store.isGranted(target.id, caller))) {
      return this.refuse(ctx, 'not_granted');
    }
    ctx.granted = true;
    const callerProfileId = input.agentProfileId ?? null;
    if (
      caller === target.agentConnectionId &&
      callerProfileId === (target.agentProfileId ?? null)
    ) {
      return this.refuse(ctx, 'self_dispatch_not_allowed');
    }
    if (await this.isPingLoop(caller, callerProfileId, target)) {
      return this.refuse(ctx, 'ping_loop_detected');
    }
    const task = await this.store.createTask({
      dispatchTargetId: target.id,
      createdByAgentConnectionId: caller,
      ...(input.agentProfileId !== undefined ? { agentProfileId: input.agentProfileId } : {}),
      ...(input.createdByUserId !== undefined ? { createdByUserId: input.createdByUserId } : {}),
      title,
      instructions: instructions ?? '',
      status: 'approved',
      now: this.now(),
    });
    if (!task) return this.refuse(ctx, 'target_missing');
    return this.fire(task.id, caller, requestId);
  }

  /**
   * grant -> target readiness -> read the token -> claim once -> URL policy ->
   * POST -> record. Never retries.
   */
  private async fire(
    taskId: string,
    caller: string,
    requestId: string | null,
  ): Promise<DispatchCallResult> {
    const task = await this.store.getTask(taskId);
    if (!task) return this.refuse(null, 'not_found');
    const ctx: DispatchContext = {
      requestId,
      workspaceId: task.workspaceId,
      caller,
      targetId: task.dispatchTargetId,
      task,
      granted: false,
    };
    const target = task.dispatchTargetId
      ? await this.store.getTarget(task.dispatchTargetId)
      : undefined;
    if (!target) return this.refuse(ctx, 'target_missing');
    if (!(await this.store.isGranted(target.id, caller))) return this.refuse(ctx, 'not_granted');
    ctx.granted = true;
    if (target.credentialStatus !== 'active') return this.refuse(ctx, target.credentialStatus);
    if (!(HANDOFF_PROVIDERS as readonly string[]).includes(target.provider)) {
      return this.refuse(ctx, 'provider_unsupported');
    }
    // A token that is missing or cannot be read refuses before the claim, so
    // the task stays approved and can be fired once the token is set again.
    let token: string | undefined;
    try {
      token = await this.secrets.getTargetToken(target.id);
    } catch {
      token = undefined;
    }
    if (!token) return this.refuse(ctx, 'no_token');
    // The URL policy refuses before the claim, so a passing failure (a DNS
    // lookup, say) leaves the task approved instead of failing it.
    if (!(await this.fireUrlPolicy(target.provider, target.fireUrl)).ok) {
      token = undefined;
      return this.refuse(ctx, 'fire_url_not_allowed');
    }

    const now = this.now();
    const claim = await this.store.claimTask({
      taskId: task.id,
      callerAgentConnectionId: caller,
      claimDeadlineAt: new Date(now.getTime() + HANDOFF_CLAIM_DEADLINE_MS),
      now,
    });
    if (!claim.ok) {
      token = undefined;
      if (claim.reason === 'not_granted') ctx.granted = false;
      return this.refuse(
        ctx,
        claim.reason,
        'retryAfterMs' in claim ? safeDelay(claim.retryAfterMs) : undefined,
      );
    }

    let result: FireResult;
    try {
      result =
        target.provider === 'claude_code_routine'
          ? await fireClaudeRoutine({
              fireUrl: target.fireUrl,
              token,
              taskId: task.id,
              fetchImpl: this.options.fetchImpl,
              timeoutMs: this.options.fireTimeoutMs,
            })
          : await fireSignedWebhook({
              fireUrl: target.fireUrl,
              secret: token,
              taskId: task.id,
              targetId: target.id,
              targetName: target.name,
              profileSlug: target.profileSlug ?? null,
              fetchImpl: this.options.fetchImpl,
              timeoutMs: this.options.fireTimeoutMs,
              now,
            });
    } catch {
      // Something failed after the claim: the request may have gone out.
      result = { outcome: 'fire_unknown', reason: 'network_error', httpStatus: null };
    }
    token = undefined;

    const runDeadline = new Date(this.now().getTime() + HANDOFF_RUN_DEADLINE_MS);
    let recorded: HandoffTask | undefined;
    switch (result.outcome) {
      case 'accepted':
        recorded = await this.store.finishClaim(task.id, {
          status: 'fired',
          providerSessionId: result.providerSessionId,
          providerSessionUrl: result.providerSessionUrl,
          deadlineAt: runDeadline,
        });
        break;
      case 'fire_unknown':
        recorded = await this.store.finishClaim(task.id, {
          status: 'fire_unknown',
          failureReason: result.reason,
          deadlineAt: runDeadline,
        });
        break;
      case 'rejected_auth':
        recorded = await this.store.finishClaim(task.id, {
          status: 'failed',
          failureReason: 'provider_auth',
        });
        await this.store.setTargetCredentialStatus(target.id, 'reauth_required');
        break;
      case 'rejected_not_found':
        recorded = await this.store.finishClaim(task.id, {
          status: 'failed',
          failureReason: 'provider_not_found',
        });
        break;
      case 'rejected_rate_limited':
        recorded = await this.store.finishClaim(task.id, {
          status: 'failed',
          failureReason: 'provider_rate_limited',
        });
        break;
      case 'rejected_other':
        recorded = await this.store.finishClaim(task.id, {
          status: 'failed',
          failureReason: result.reason,
        });
        break;
      case 'fire_url_not_allowed':
        recorded = await this.store.finishClaim(task.id, {
          status: 'failed',
          failureReason: 'fire_url_not_allowed',
        });
        break;
    }
    const fired = result.outcome !== 'fire_url_not_allowed';
    this.log(
      `handoff.fire task=${task.id} target=${target.id} http_status=${result.httpStatus ?? '-'} outcome=${result.outcome}`,
    );
    await this.emit({
      type: 'dispatch_attempted',
      requestId,
      workspaceId: task.workspaceId,
      callerAgentConnectionId: caller,
      targetId: target.id,
      taskId: task.id,
      granted: true,
      outcome: result.outcome,
      fired,
      httpStatus: result.httpStatus,
    });
    const status = recorded?.status ?? (await this.store.getTask(task.id))?.status ?? null;
    return {
      taskId: task.id,
      status,
      fired,
      outcome: result.outcome,
      ...(result.outcome === 'accepted' ? { providerSessionUrl: result.providerSessionUrl } : {}),
    };
  }

  /**
   * A provider says a run stopped (for example a Claude Code hook on a
   * failed stop): the live task of that session fails now instead of at the
   * run deadline, and its result webhook is queued. Undefined when the store
   * does not support it, the session is unknown, or the task already ended.
   *
   * This trusts whoever knows the session id. A host that takes these events
   * from the network should treat the id as the only proof, accept only
   * fixed failure reasons and summaries, and rate-limit the endpoint.
   */
  async failFromProviderEvent(input: {
    providerSessionId: string;
    failureReason: string;
    summary: string;
  }): Promise<HandoffTask | undefined> {
    if (!this.store.failTaskFromProviderEvent) return undefined;
    const failureReason = input.failureReason.slice(0, HANDOFF_LIMITS.failureReasonMax);
    const task = await this.store.failTaskFromProviderEvent({
      providerSessionId: input.providerSessionId,
      failureReason,
      result: { summary: input.summary.slice(0, HANDOFF_LIMITS.summaryMax) },
      now: this.now(),
    });
    if (task) this.log(`handoff.provider_event task=${task.id} status=failed`);
    return task;
  }

  /** The task, for the Agent that sent it or any Agent granted on its target. */
  async getTaskForCaller(taskId: string, caller: string): Promise<HandoffTask> {
    const task = await this.store.getTask(taskId);
    const allowed =
      task &&
      (task.createdByAgentConnectionId === caller ||
        (task.dispatchTargetId !== null &&
          (await this.store.isGranted(task.dispatchTargetId, caller))));
    if (!task || !allowed) throw new HandoffError('task_not_found', 'No task with that id.');
    return task;
  }

  /** The task, when `runner` runs its target. A deleted target has no runner. */
  private async runnerTask(taskId: string, runner: string): Promise<HandoffTask> {
    const task = await this.store.getTask(taskId);
    const target = task?.dispatchTargetId
      ? await this.store.getTarget(task.dispatchTargetId)
      : undefined;
    if (!task || target?.agentConnectionId !== runner) {
      throw new HandoffError('task_not_found', 'No task with that id for this Agent.');
    }
    return task;
  }

  /** The runner reads its task. The first read moves `fired` to `running`. */
  async readTask(taskId: string, runner: string): Promise<HandoffTask> {
    let task = await this.runnerTask(taskId, runner);
    if (task.status === 'fired') {
      task =
        (await this.store.markRunning(task.id, this.now())) ?? (await this.store.getTask(task.id))!;
    }
    return task;
  }

  /** The runner reports once. A closed task (or one that timed out) refuses with `task_closed`. */
  async reportResult(input: {
    taskId: string;
    runnerAgentConnectionId: string;
    status: unknown;
    summary: unknown;
    prUrl?: unknown;
  }): Promise<HandoffTask> {
    if (input.status !== 'succeeded' && input.status !== 'failed') {
      throw invalid('status must be succeeded or failed.', 'status');
    }
    if (typeof input.summary !== 'string' || input.summary.length > HANDOFF_LIMITS.summaryMax) {
      throw invalid(
        `summary is required, at most ${HANDOFF_LIMITS.summaryMax} characters.`,
        'summary',
      );
    }
    const prUrl = input.prUrl;
    if (
      prUrl !== undefined &&
      prUrl !== null &&
      (typeof prUrl !== 'string' || prUrl.length > HANDOFF_LIMITS.urlMax || !isHttpsUrl(prUrl))
    ) {
      throw invalid('pr_url must be an https:// URL.', 'pr_url');
    }
    const task = await this.runnerTask(input.taskId, input.runnerAgentConnectionId);
    const reported = await this.store.reportResult({
      taskId: task.id,
      status: input.status,
      result: { summary: input.summary },
      prUrl: typeof prUrl === 'string' ? prUrl : null,
      failureReason:
        input.status === 'failed' ? input.summary.slice(0, HANDOFF_LIMITS.failureReasonMax) : null,
      now: this.now(),
    });
    if (!reported) {
      const current = await this.store.getTask(task.id);
      throw new HandoffError(
        'task_closed',
        current?.status === 'timed_out'
          ? 'This task timed out before a result was reported.'
          : 'This task is already finished.',
        { status: current?.status ?? null },
      );
    }
    return reported;
  }

  // ------------------------------------------------------- result webhooks

  /**
   * Sets where `agent`'s results go. A new signing secret is generated unless
   * one is given (at least 32 characters, no spaces); either way it is
   * returned here and never again.
   */
  async setResultWebhook(
    agent: string,
    url: string,
    options: {
      secret?: string;
      /** Who made the change, for stores that record it. Default `user`. */
      changedBy?: 'user' | 'agent';
      createdByUserId?: string | null;
    } = {},
  ): Promise<{ webhook: HandoffResultWebhook; secret: string }> {
    const id = agentId(agent, 'agent');
    if (!isAllowedWebhookUrl(url)) {
      throw new HandoffError(
        'webhook_url_not_allowed',
        'A webhook URL must be https://, or http:// to this machine (localhost).',
      );
    }
    const policy = await this.webhookUrlPolicy(url);
    if (!policy.ok) {
      throw new HandoffError(
        'webhook_url_not_allowed',
        policy.message ?? 'That webhook URL is not allowed here.',
        policy.problem ? { problem: policy.problem } : {},
      );
    }
    const secret = options.secret?.trim()
      ? signingSecret(options.secret, ' Leave it out to get a generated one.')
      : generateSecret();
    const now = this.now();
    if (this.store.saveResultWebhook) {
      // The store keeps the secret with the webhook row, in one write.
      const webhook = await this.store.saveResultWebhook({
        agentConnectionId: id,
        url,
        secret,
        changedBy: options.changedBy ?? 'user',
        ...(options.createdByUserId !== undefined
          ? { createdByUserId: options.createdByUserId }
          : {}),
        now,
      });
      return { webhook, secret };
    }
    await this.secrets.setWebhookSecret(id, secret);
    const webhook = await this.store.putResultWebhook({ agentConnectionId: id, url, now });
    return { webhook, secret };
  }

  async removeResultWebhook(agent: string): Promise<boolean> {
    // Trimmed like setResultWebhook, so the secret saved under that name is the one removed.
    const id = agentId(agent, 'agent');
    const removed = await this.store.deleteResultWebhook(id);
    await this.secrets.deleteWebhookSecret(id);
    return removed;
  }

  // ------------------------------------------------------------ background

  /** Times out open tasks past their deadline. Safe to run from several processes. */
  async expireTasks(input: { limit?: number } = {}): Promise<string[]> {
    const ids = await this.store.sweepTimedOut({ now: this.now(), limit: input.limit ?? 500 });
    if (ids.length > 0) this.log(`handoff.expired count=${ids.length}`);
    return ids;
  }

  /**
   * Sends due result webhooks: one signed POST each, no redirects, retried on
   * a network error, timeout or 5xx with backoff (a later run, not a sleep).
   */
  async deliverResults(input: { limit?: number; maxPasses?: number } = {}): Promise<{
    delivered: number;
    failed: number;
    retrying: number;
  }> {
    const limit = input.limit ?? 5;
    const counts = { delivered: 0, failed: 0, retrying: 0 };
    for (let pass = 0; pass < (input.maxPasses ?? 10); pass += 1) {
      const claimed = await this.store.claimDueDeliveries({ now: this.now(), limit });
      for (const delivery of claimed) {
        let outcome: HandoffDeliveryAttemptOutcome;
        try {
          outcome = await this.attemptDelivery(delivery);
        } catch {
          outcome = { kind: 'retryable', httpStatus: null, error: 'internal_error' };
        }
        const status = await this.store.recordDeliveryAttempt({
          delivery,
          outcome,
          now: this.now(),
        });
        counts[status === 'pending' ? 'retrying' : status] += 1;
        const outcomeClass = outcome.kind === 'delivered' ? 'delivered' : outcome.error;
        this.log(
          `handoff.webhook delivery=${delivery.id} task=${delivery.dispatchTaskId ?? '-'} attempt=${delivery.attempts} http_status=${outcome.httpStatus ?? '-'} outcome=${outcomeClass} status=${status}`,
        );
        await this.emitDelivery({
          type: 'delivery_attempted',
          deliveryId: delivery.id,
          workspaceId: delivery.workspaceId,
          agentConnectionId: delivery.agentConnectionId,
          agentProfileId: delivery.agentProfileId ?? null,
          taskId: delivery.dispatchTaskId,
          event: delivery.event,
          attempt: delivery.attempts,
          httpStatus: outcome.httpStatus,
          outcome: outcomeClass,
          status,
        });
      }
      if (claimed.length < limit) break;
    }
    return counts;
  }

  /** Where a delivery goes: the store's routing when it has one, else the Agent's webhook. */
  private async resolveDelivery(delivery: HandoffDelivery): Promise<ResolvedDelivery> {
    if (this.store.resolveDelivery) return this.store.resolveDelivery(delivery);
    const webhook = await this.store.getResultWebhook(delivery.agentConnectionId);
    return { url: webhook?.url ?? null, profile: null };
  }

  private async attemptDelivery(delivery: HandoffDelivery): Promise<HandoffDeliveryAttemptOutcome> {
    if (!isWebhookEvent(delivery.event)) {
      return { kind: 'permanent', httpStatus: null, error: 'unknown_event' };
    }
    const destination = await this.resolveDelivery(delivery);
    if (!destination.url) return { kind: 'permanent', httpStatus: null, error: 'webhook_removed' };
    const url = destination.url;
    const profile = destination.profile;

    let payload: TaskFinishedPayload;
    if (delivery.event === WEBHOOK_EVENT_TASK_FINISHED) {
      const task = delivery.dispatchTaskId
        ? await this.store.getTask(delivery.dispatchTaskId)
        : undefined;
      if (!task || !isTerminalStatus(task.status)) {
        return { kind: 'permanent', httpStatus: null, error: 'task_not_terminal' };
      }
      const target = task.dispatchTargetId
        ? await this.store.getTarget(task.dispatchTargetId)
        : undefined;
      const summary =
        task.result && typeof task.result.summary === 'string' ? task.result.summary : null;
      payload = buildTaskFinishedPayload({
        taskId: task.id,
        status: task.status,
        title: task.title,
        summary,
        prUrl: task.resultPrUrl,
        providerSessionUrl: task.providerSessionUrl,
        targetAgentName: target ? (target.name ?? target.agentConnectionId) : null,
        failureReason: task.failureReason,
        reportedAt: task.reportedAt ?? task.updatedAt,
        profileSlug: profile?.slug ?? null,
        profileName: profile?.name ?? null,
      });
    } else {
      payload = buildTestPayload(this.now(), profile);
    }
    if (!isAllowedWebhookUrl(url)) {
      return { kind: 'permanent', httpStatus: null, error: 'url_not_allowed' };
    }
    const verdict = await this.webhookUrlPolicy(url);
    if (!verdict.ok) {
      return verdict.retryable
        ? { kind: 'retryable', httpStatus: null, error: 'network_error' }
        : { kind: 'permanent', httpStatus: null, error: 'url_not_allowed' };
    }
    let secret: string | undefined;
    try {
      secret = this.secrets.getDeliverySecret
        ? await this.secrets.getDeliverySecret(delivery)
        : await this.secrets.getWebhookSecret(delivery.agentConnectionId);
    } catch {
      secret = undefined;
    }
    if (!secret) return { kind: 'permanent', httpStatus: null, error: 'secret_unavailable' };

    const rawBody = JSON.stringify(payload);
    const headers = await signedHeaders({
      event: payload.event,
      deliveryId: delivery.id,
      secret,
      rawBody,
      now: this.now(),
    });
    secret = undefined;
    let response: Response;
    try {
      response = await (this.options.fetchImpl ?? fetch)(url, {
        method: 'POST',
        headers,
        body: rawBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.options.webhookTimeoutMs ?? WEBHOOK_TIMEOUT_MS),
      });
    } catch (error) {
      return {
        kind: 'retryable',
        httpStatus: null,
        error: isTimeoutOrAbort(error) ? 'timeout' : 'network_error',
      };
    }
    await response.body?.cancel().catch(() => undefined);
    const status = response.status;
    if (status >= 200 && status < 300) return { kind: 'delivered', httpStatus: status };
    if (status >= 500) return { kind: 'retryable', httpStatus: status, error: 'http_5xx' };
    if (status === 0 || (status >= 300 && status < 400)) {
      return { kind: 'permanent', httpStatus: status, error: 'redirect' };
    }
    return { kind: 'permanent', httpStatus: status, error: 'http_4xx' };
  }
}

/** A message safe to print: known secrets and anything token-shaped removed. */
export function safeErrorMessage(
  error: unknown,
  secrets: readonly (string | undefined)[] = [],
): string {
  return redactSecrets(error instanceof Error ? error.message : String(error), secrets);
}
