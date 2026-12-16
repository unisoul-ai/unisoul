/**
 * Fires a Claude Code routine. Experimental: the routine fire endpoint is in
 * beta and may change.
 *
 * - The body is only `{"text": "<task id>"}`. The instructions stay in the
 *   handoff store; the routine reads them with `read_task`.
 * - The URL is pinned before any network call and redirects are refused, so
 *   the bearer token cannot be moved to another host.
 * - No retries. A timeout or network error is `fire_unknown`: the routine may
 *   have started, so firing again could run the task twice.
 * - Nothing here logs.
 */
import { isAllowedFireUrl } from '../urls.js';
import {
  FIRE_TIMEOUT_MS,
  classifyRejection,
  isTimeoutOrAbort,
  type FetchLike,
  type FireResult,
} from './types.js';

export const CLAUDE_ROUTINE_ANTHROPIC_VERSION = '2023-06-01';
export const CLAUDE_ROUTINE_ANTHROPIC_BETA = 'experimental-cc-routine-2026-04-01';

const MAX_SESSION_ID_LENGTH = 256;
const MAX_SESSION_URL_LENGTH = 2048;

function boundedString(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

function sessionUrl(value: unknown): string | null {
  const url = boundedString(value, MAX_SESSION_URL_LENGTH);
  return url && url.startsWith('https://') ? url : null;
}

export async function fireClaudeRoutine(input: {
  fireUrl: string;
  token: string;
  taskId: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<FireResult> {
  if (!isAllowedFireUrl('claude_code_routine', input.fireUrl)) {
    return { outcome: 'fire_url_not_allowed', httpStatus: null };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(input.fireUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${input.token}`,
        'anthropic-version': CLAUDE_ROUTINE_ANTHROPIC_VERSION,
        'anthropic-beta': CLAUDE_ROUTINE_ANTHROPIC_BETA,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text: input.taskId }),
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

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // The routine may have started; never treat this as a clean failure.
    return {
      outcome: 'fire_unknown',
      reason: isTimeoutOrAbort(error) ? 'timeout' : 'unexpected_response',
      httpStatus: response.status,
    };
  }
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  if (record?.type !== 'routine_fire') {
    return { outcome: 'fire_unknown', reason: 'unexpected_response', httpStatus: response.status };
  }
  return {
    outcome: 'accepted',
    httpStatus: response.status,
    providerSessionId: boundedString(record.claude_code_session_id, MAX_SESSION_ID_LENGTH),
    providerSessionUrl: sessionUrl(record.claude_code_session_url),
  };
}
