/** Why GitHub did not serve a read. */
export type GithubRefusalReason = 'access_refused' | 'rate_limited' | 'error';

/**
 * One api.github.com read that did not succeed on its first attempt. Holds no
 * token, header or response body, so it is safe to log.
 */
export interface GithubRefusalEvent {
  /** HTTP status of the first attempt. */
  status: number;
  reason: GithubRefusalReason;
  /** Empty when the URL does not name an owner, such as a code search. */
  owner: string;
  /** Null for an organization or user read. */
  repo: string | null;
  /** Whether the first attempt sent the configured token. */
  authenticated: boolean;
  /** Outcome of the one anonymous retry. */
  fallback: 'succeeded' | 'failed' | 'not_tried';
  /** Status of the anonymous retry. Null when it was not tried or did not connect. */
  fallbackStatus: number | null;
  fallbackRateLimited: boolean;
}

export type GithubCredential = 'token' | 'anonymous';

export interface GithubApiAttempt {
  credential: GithubCredential;
  status: number;
  headers: Headers;
}

export interface GithubApiResult {
  response: Response;
  /** Which credential produced `response`. */
  credential: GithubCredential;
  /** Every request made for this read, oldest first. */
  attempts: GithubApiAttempt[];
  /** True when the anonymous retry threw, for example on a timeout. */
  fallbackThrew: boolean;
}

export interface GithubApiReader {
  /** The credential the next read of this URL starts with. */
  credentialFor(url: string): GithubCredential;
  get(
    url: string,
    init?: {
      headers?: Record<string, string>;
      redirect?: 'follow' | 'error' | 'manual';
      /** Called once per attempt, so the retry gets its own timeout. */
      signal?: () => AbortSignal;
      /** False skips the anonymous retry. */
      allowFallback?: boolean;
    },
  ): Promise<GithubApiResult>;
}

function apiUrl(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.host === 'api.github.com' ? parsed : null;
  } catch {
    return null;
  }
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The repository, organization or user a URL reads. Null for anything else, such as search. */
function publicSubject(url: string): { key: string; owner: string; repo: string | null } | null {
  const [kind, owner, repo] = (apiUrl(url)?.pathname ?? '').split('/').filter(Boolean).map(decoded);
  if (!owner) {
    return null;
  }
  if (kind === 'repos' && repo) {
    return { key: `repos/${owner}/${repo}`.toLowerCase(), owner, repo };
  }
  if (kind === 'orgs' || kind === 'users') {
    return { key: `${kind}/${owner}`.toLowerCase(), owner, repo: null };
  }
  return null;
}

/**
 * Tell a credential that may not read something apart from a rate limit.
 * GitHub answers 403 for both. A limit carries `retry-after`, a spent
 * `x-ratelimit-remaining`, or says so in the body (secondary limits).
 */
export function classifyGithubRefusal(
  status: number,
  headers: { get(name: string): string | null },
  bodyText = '',
): GithubRefusalReason {
  if (status === 429) {
    return 'rate_limited';
  }
  if (status === 401 || status === 404) {
    return 'access_refused';
  }
  if (status !== 403) {
    return 'error';
  }
  const remaining = headers.get('x-ratelimit-remaining')?.trim();
  if (headers.get('retry-after') || (remaining && Number(remaining) <= 0)) {
    return 'rate_limited';
  }
  return /rate limit|abuse detection/i.test(bodyText) ? 'rate_limited' : 'access_refused';
}

async function refusalReason(response: Response): Promise<GithubRefusalReason> {
  let body = '';
  if (response.status === 403) {
    body = await response
      .clone()
      .text()
      .catch(() => '');
  }
  return classifyGithubRefusal(response.status, response.headers, body);
}

/** Free an unread body. Not awaited: a cloned body only settles with its twin. */
function discard(response: Response): void {
  response.body?.cancel().catch(() => undefined);
}

function served(response: Response): boolean {
  return response.ok || response.status === 304;
}

/**
 * GET api.github.com with a token that may not be able to read every public
 * repository (an organization can refuse a token that anonymous callers do not
 * need). When an authenticated repository, organization or user read is
 * refused with 401, 403 or 404, the same URL is read once more without the
 * token. If that works, later reads of the same repository skip the token.
 *
 * The retry sends no credential, so it can only return public data. A rate
 * limit is never retried this way. The token is sent to api.github.com only.
 */
export function createGithubApiReader(
  options: {
    fetchImpl?: typeof fetch;
    token?: string | null;
    onRefusal?: (event: GithubRefusalEvent) => void;
  } = {},
): GithubApiReader {
  const fetchImpl = options.fetchImpl ?? fetch;
  const anonymousSubjects = new Set<string>();

  function credentialFor(url: string): GithubCredential {
    if (!options.token || !apiUrl(url)) {
      return 'anonymous';
    }
    const subject = publicSubject(url);
    return subject && anonymousSubjects.has(subject.key) ? 'anonymous' : 'token';
  }

  return {
    credentialFor,
    async get(url, init = {}) {
      const send = (credential: GithubCredential): Promise<Response> =>
        fetchImpl(url, {
          headers: {
            ...init.headers,
            ...(credential === 'token' ? { authorization: `Bearer ${options.token}` } : {}),
          },
          ...(init.redirect ? { redirect: init.redirect } : {}),
          ...(init.signal ? { signal: init.signal() } : {}),
        });
      const credential = credentialFor(url);
      const first = await send(credential);
      const attempts: GithubApiAttempt[] = [
        { credential, status: first.status, headers: first.headers },
      ];
      const result: GithubApiResult = {
        response: first,
        credential,
        attempts,
        fallbackThrew: false,
      };
      if (served(first) || !apiUrl(url)) {
        return result;
      }
      const subject = publicSubject(url);
      const event: GithubRefusalEvent = {
        status: first.status,
        reason: await refusalReason(first),
        owner: subject?.owner ?? '',
        repo: subject?.repo ?? null,
        authenticated: credential === 'token',
        fallback: 'not_tried',
        fallbackStatus: null,
        fallbackRateLimited: false,
      };
      if (
        subject &&
        credential === 'token' &&
        event.reason === 'access_refused' &&
        init.allowFallback !== false
      ) {
        event.fallback = 'failed';
        try {
          const retry = await send('anonymous');
          attempts.push({
            credential: 'anonymous',
            status: retry.status,
            headers: retry.headers,
          });
          event.fallbackStatus = retry.status;
          if (served(retry)) {
            event.fallback = 'succeeded';
            anonymousSubjects.add(subject.key);
            result.response = retry;
            result.credential = 'anonymous';
            discard(first);
          } else {
            event.fallbackRateLimited = (await refusalReason(retry)) === 'rate_limited';
            discard(retry);
          }
        } catch {
          result.fallbackThrew = true;
        }
      }
      options.onRefusal?.(event);
      return result;
    },
  };
}
