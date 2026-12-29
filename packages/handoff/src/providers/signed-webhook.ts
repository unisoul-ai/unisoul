/**
 * Wakes a runner with a signed webhook: one POST of `dispatch_task.wake`
 * (`{ event, task_id, target_id }`, plus `target_name` and `profile_slug` when
 * the target has them), signed with the target's secret in the same scheme as
 * result webhooks. The runner verifies it with
 * `@unisoul-ai/handoff-protocol` and reads the instructions with `read_task`.
 *
 * Same rules as the routine provider: the URL is checked before the request,
 * redirects are refused, there are no retries, and a timeout is `fire_unknown`.
 * Any 2xx is accepted.
 */
import {
  WEBHOOK_EVENT_TASK_WAKE,
  signedHeaders,
  type TaskWakePayload,
} from '@unisoul-ai/handoff-protocol';
import { randomUUID } from 'node:crypto';
import { isAllowedFireUrl } from '../urls.js';
import {
  FIRE_TIMEOUT_MS,
  classifyRejection,
  isTimeoutOrAbort,
  type FetchLike,
  type FireResult,
} from './types.js';

export async function fireSignedWebhook(input: {
  fireUrl: string;
  secret: string;
  taskId: string;
  targetId: string;
  targetName?: string | null;
  profileSlug?: string | null;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  now?: Date;
}): Promise<FireResult> {
  if (!isAllowedFireUrl('signed_webhook', input.fireUrl)) {
    return { outcome: 'fire_url_not_allowed', httpStatus: null };
  }
  const payload: TaskWakePayload = {
    event: WEBHOOK_EVENT_TASK_WAKE,
    task_id: input.taskId,
    target_id: input.targetId,
    ...(input.targetName ? { target_name: input.targetName } : {}),
    ...(input.profileSlug ? { profile_slug: input.profileSlug } : {}),
  };
  const rawBody = JSON.stringify(payload);
  const headers = await signedHeaders({
    event: WEBHOOK_EVENT_TASK_WAKE,
    deliveryId: randomUUID(),
    secret: input.secret,
    rawBody,
    now: input.now ?? new Date(),
  });
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(input.fireUrl, {
      method: 'POST',
      headers,
      body: rawBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(input.timeoutMs ?? FIRE_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      outcome: 'fire_unknown',
      reason: isTimeoutOrAbort(error) ? 'timeout' : 'network_error',
      httpStatus: null,
    };
  }
  if (!response.ok) return classifyRejection(response);
  await response.body?.cancel().catch(() => undefined);
  return {
    outcome: 'accepted',
    httpStatus: response.status,
    providerSessionId: null,
    providerSessionUrl: null,
  };
}
