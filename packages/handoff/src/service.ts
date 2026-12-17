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
import type { HandoffStore } from './store.js';
import {
  HANDOFF_CLAIM_DEADLINE_MS,
  HANDOFF_LIMITS,
  HANDOFF_PROVIDERS,
  HANDOFF_RUN_DEADLINE_MS,
  HandoffError,
  isTerminalStatus,
  type HandoffDelivery,
  type HandoffDeliveryAttemptOutcome,
  type HandoffProvider,
  type HandoffResultWebhook,
  type HandoffTarget,
  type HandoffTask,
  type HandoffTaskStatus,
} from './types.js';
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
  | 'already_claimed';

export type DispatchOutcome = FireResult['outcome'] | 'token_unavailable';

export interface DispatchCallResult {
  taskId: string | null;
  status: HandoffTaskStatus | null;
  /** True only when a request was sent to the provider. */
  fired: boolean;
  reason?: DispatchRefusalReason;
  outcome?: DispatchOutcome;
  providerSessionUrl?: string | null;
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
}

const RECORDED_REFUSALS: ReadonlySet<DispatchRefusalReason> = new Set([
  'reauth_required',
  'revoked',
  'no_token',
  'provider_unsupported',
]);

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
    token?: string;
    secret?: string;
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
    const name = optionalText(input.name, HANDOFF_LIMITS.titleMax, 'name');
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

  async grant(targetId: string, grantee: string) {
    return this.store.grant({ targetId, granteeAgentConnectionId: agentId(grantee, 'agent') });
  }

  async revoke(targetId: string, grantee: string) {
    return this.store.revoke({ targetId, granteeAgentConnectionId: agentId(grantee, 'agent') });
  }

  // --------------------------------------------------------------- dispatch

  private async refuse(
    task: HandoffTask | null,
    reason: DispatchRefusalReason,
  ): Promise<DispatchCallResult> {
    if (task && RECORDED_REFUSALS.has(reason)) {
      // The task stays approved; record why. Only an approved task is touched.
      await this.store.noteRefusal(task.id, reason, this.now());
    }
    this.log(`handoff.refused task=${task?.id ?? '-'} reason=${reason}`);
    return {
      taskId: task?.id ?? null,
      status: task ? ((await this.store.getTask(task.id))?.status ?? null) : null,
      fired: false,
      reason,
    };
  }

  /**
   * Hands a task to a target. Without `taskId`: the caller's grant is the
   * approval, so the task is created approved and fired in this call. No
   * grant means no task. With `taskId`: an approved task that was refused
   * before firing is tried again; any later status is only reported back.
   */
  async dispatch(input: {
    callerAgentConnectionId: string;
    targetId: string;
    title?: unknown;
    instructions?: unknown;
    taskId?: string | null;
  }): Promise<DispatchCallResult> {
    const caller = agentId(input.callerAgentConnectionId, 'caller');
    const title = optionalText(input.title, HANDOFF_LIMITS.titleMax, 'title');
    const instructions = optionalText(
      input.instructions,
      HANDOFF_LIMITS.instructionsMax,
      'instructions',
    );
    const target = await this.store.getTarget(input.targetId);

    if (input.taskId) {
      const task = await this.store.getTask(input.taskId);
      const matches = task?.dispatchTargetId === input.targetId;
      if (task && matches && task.status === 'approved') {
        return this.fire(task.id, caller);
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

    if (!target || !(await this.store.isGranted(target.id, caller))) {
      return this.refuse(null, 'not_granted');
    }
    const task = await this.store.createTask({
      dispatchTargetId: target.id,
      createdByAgentConnectionId: caller,
      title,
      instructions: instructions ?? '',
      status: 'approved',
      now: this.now(),
    });
    if (!task) return this.refuse(null, 'target_missing');
    return this.fire(task.id, caller);
  }

  /** grant -> target readiness -> claim once -> read the token -> POST -> record. Never retries. */
  private async fire(taskId: string, caller: string): Promise<DispatchCallResult> {
    const task = await this.store.getTask(taskId);
    if (!task) return this.refuse(null, 'not_found');
    const target = task.dispatchTargetId
      ? await this.store.getTarget(task.dispatchTargetId)
      : undefined;
    if (!target) return this.refuse(task, 'target_missing');
    if (!(await this.store.isGranted(target.id, caller))) return this.refuse(task, 'not_granted');
    if (target.credentialStatus !== 'active') return this.refuse(task, target.credentialStatus);
    if (!(HANDOFF_PROVIDERS as readonly string[]).includes(target.provider)) {
      return this.refuse(task, 'provider_unsupported');
    }
    let token: string | undefined;
    try {
      token = await this.secrets.getTargetToken(target.id);
    } catch {
      token = undefined;
    }
    if (!token) return this.refuse(task, 'no_token');

    const now = this.now();
    const claim = await this.store.claimTask({
      taskId: task.id,
      callerAgentConnectionId: caller,
      claimDeadlineAt: new Date(now.getTime() + HANDOFF_CLAIM_DEADLINE_MS),
      now,
    });
    if (!claim.ok) return this.refuse(task, claim.reason);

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
    this.log(
      `handoff.fire task=${task.id} target=${target.id} http_status=${result.httpStatus ?? '-'} outcome=${result.outcome}`,
    );
    const status = recorded?.status ?? (await this.store.getTask(task.id))?.status ?? null;
    return {
      taskId: task.id,
      status,
      fired: result.outcome !== 'fire_url_not_allowed',
      outcome: result.outcome,
      ...(result.outcome === 'accepted' ? { providerSessionUrl: result.providerSessionUrl } : {}),
    };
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

  /** Sets where `agent`'s results go, with a new signing secret returned once. */
  async setResultWebhook(
    agent: string,
    url: string,
  ): Promise<{ webhook: HandoffResultWebhook; secret: string }> {
    const id = agentId(agent, 'agent');
    if (!isAllowedWebhookUrl(url)) {
      throw new HandoffError(
        'webhook_url_not_allowed',
        'A webhook URL must be https://, or http:// to this machine (localhost).',
      );
    }
    const secret = generateSecret();
    await this.secrets.setWebhookSecret(id, secret);
    const webhook = await this.store.putResultWebhook({
      agentConnectionId: id,
      url,
      now: this.now(),
    });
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
        this.log(
          `handoff.webhook delivery=${delivery.id} task=${delivery.dispatchTaskId ?? '-'} attempt=${delivery.attempts} http_status=${outcome.httpStatus ?? '-'} outcome=${outcome.kind === 'delivered' ? 'delivered' : outcome.error} status=${status}`,
        );
      }
      if (claimed.length < limit) break;
    }
    return counts;
  }

  private async attemptDelivery(delivery: HandoffDelivery): Promise<HandoffDeliveryAttemptOutcome> {
    if (!isWebhookEvent(delivery.event)) {
      return { kind: 'permanent', httpStatus: null, error: 'unknown_event' };
    }
    const webhook = await this.store.getResultWebhook(delivery.agentConnectionId);
    if (!webhook) return { kind: 'permanent', httpStatus: null, error: 'webhook_removed' };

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
      });
    } else {
      payload = buildTestPayload(this.now());
    }
    if (!isAllowedWebhookUrl(webhook.url)) {
      return { kind: 'permanent', httpStatus: null, error: 'url_not_allowed' };
    }
    let secret: string | undefined;
    try {
      secret = await this.secrets.getWebhookSecret(delivery.agentConnectionId);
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
      response = await (this.options.fetchImpl ?? fetch)(webhook.url, {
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
