/** What a provider reports about one fire. Nothing here carries a token or a body. */
export type FireUnknownReason = 'timeout' | 'network_error' | 'unexpected_response';

export type FireResult =
  | {
      outcome: 'accepted';
      httpStatus: number;
      providerSessionId: string | null;
      providerSessionUrl: string | null;
    }
  | { outcome: 'fire_unknown'; reason: FireUnknownReason; httpStatus: number | null }
  | { outcome: 'rejected_auth'; httpStatus: number }
  | { outcome: 'rejected_not_found'; httpStatus: number }
  | { outcome: 'rejected_rate_limited'; httpStatus: number }
  | {
      outcome: 'rejected_other';
      httpStatus: number;
      reason: 'provider_redirect' | 'provider_http_error';
    }
  | { outcome: 'fire_url_not_allowed'; httpStatus: null };

export type FireOutcome = FireResult['outcome'];

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export const FIRE_TIMEOUT_MS = 10_000;

export function isTimeoutOrAbort(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

/** Classifies a non-2xx answer. The body is drained, never read into anything kept. */
export async function classifyRejection(response: Response): Promise<FireResult> {
  await response.body?.cancel().catch(() => undefined);
  const status = response.status;
  // `redirect: 'manual'` gives a 3xx (or an opaque status 0 in browsers).
  if (status === 0 || (status >= 300 && status < 400)) {
    return { outcome: 'rejected_other', httpStatus: status, reason: 'provider_redirect' };
  }
  if (status === 401 || status === 403) return { outcome: 'rejected_auth', httpStatus: status };
  if (status === 404) return { outcome: 'rejected_not_found', httpStatus: status };
  if (status === 429) return { outcome: 'rejected_rate_limited', httpStatus: status };
  // Other 4xx and every 5xx count as a definite rejection, not fire_unknown.
  return { outcome: 'rejected_other', httpStatus: status, reason: 'provider_http_error' };
}
