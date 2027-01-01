import {
  createGithubApiReader,
  type GithubApiResult,
  type GithubCredential,
  type GithubRefusalEvent,
} from './github-access.js';
import {
  codeloadTarballUrl,
  DEFAULT_REPO_ARCHIVE_LIMITS,
  extractWantedFromTarGz,
  type RepoArchiveLimits,
} from './github-archive.js';

export * from './github-access.js';
export * from './github-archive.js';

export class GithubRateLimitError extends Error {
  /**
   * True when only the anonymous limit is spent, on a client that has a token.
   * Repositories the token can read are not affected.
   */
  readonly anonymousFallback: boolean;

  constructor(message: string, options: { anonymousFallback?: boolean } = {}) {
    super(message);
    this.name = 'GithubRateLimitError';
    this.anonymousFallback = options.anonymousFallback ?? false;
  }
}

export class GithubRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GithubRequestError';
    this.status = status;
  }
}

/** A link add ran out of its request budget and should finish on the Worker. */
export class SkillScanTimeout extends Error {
  constructor() {
    super('skill_scan_timeout');
    this.name = 'SkillScanTimeout';
  }
}

export interface GithubTreeEntry {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
  /** Git file mode from the tree API. `120000` is a symlink. */
  mode?: string;
}

export interface GithubRepoPin {
  defaultBranch: string;
  commitSha: string;
  licenseSpdx: string | null;
  stars?: number | null;
  forks?: number | null;
}

export interface PublisherPin extends GithubRepoPin {
  repoEtag?: string | null;
  commitEtag?: string | null;
}

export interface GithubClient {
  readonly stopped: boolean;
  /** REST calls. A 304 does not count. raw.githubusercontent.com fetches do not count. */
  readonly requestsUsed?: number;
  readonly rawFetches?: number;
  getRepo(owner: string, repo: string): Promise<GithubRepoPin>;
  getTree(
    owner: string,
    repo: string,
    sha: string,
    /** When set, only the tree under this directory is read. */
    prefix?: string,
  ): Promise<{ entries: GithubTreeEntry[]; truncated: boolean }>;
  getBlob(owner: string, repo: string, sha: string): Promise<Buffer>;
  /** Public file bytes. Does not use the REST rate-limit budget. */
  readFile?(owner: string, repo: string, sha: string, path: string): Promise<Buffer | null>;
  /**
   * Wanted files from the codeload tarball pinned to `sha`, in one download.
   * Returns null when the archive cannot be read (the caller falls back to
   * per-file reads). Throws SkillScanTimeout past the deadline.
   */
  readArchive?(
    owner: string,
    repo: string,
    sha: string,
    wanted: ReadonlySet<string>,
    limits?: RepoArchiveLimits,
  ): Promise<Map<string, Buffer> | null>;
  searchSkillRepos(org: string): Promise<{ owner: string; repo: string; paths?: string[] }[]>;
  pins?(): Record<string, PublisherPin>;
}

export interface RateLimitDecision {
  action: 'ok' | 'retry' | 'stop';
  waitMs: number;
  reason: string;
}

/** Wait out a primary reset inside the two-hour job. A longer reset stops once. */
const MAX_WAIT_MS = 60 * 60 * 1000;
/** Leave headroom so the last calls are not the ones that trip the limit. */
const MIN_REMAINING = 25;
/** One run stops before it can spend a full authenticated hour. */
const DEFAULT_REQUEST_BUDGET = 4_500;

/** A missing header is NaN. `Number('')` would read it as a spent limit. */
function numericHeader(headers: { get(name: string): string | null }, name: string): number {
  const value = headers.get(name)?.trim();
  return value ? Number(value) : Number.NaN;
}

interface RateLimitState {
  stopped: boolean;
  stopError: string;
  remaining: number | null;
  resetAtMs: number | null;
}

function rateLimitState(): RateLimitState {
  return { stopped: false, stopError: 'github_rate_limit', remaining: null, resetAtMs: null };
}

export function rateLimitDecision(
  status: number,
  headers: { get(name: string): string | null },
  attempt: number,
  nowMs: number,
): RateLimitDecision {
  if (status !== 403 && status !== 429) {
    return { action: 'ok', waitMs: 0, reason: '' };
  }
  const remaining = numericHeader(headers, 'x-ratelimit-remaining');
  const resetSec = numericHeader(headers, 'x-ratelimit-reset');
  const retryAfter = numericHeader(headers, 'retry-after');
  if (Number.isFinite(remaining) && remaining <= 0 && Number.isFinite(resetSec)) {
    const waitMs = Math.max(0, resetSec * 1000 - nowMs);
    if (waitMs > MAX_WAIT_MS) {
      return { action: 'stop', waitMs: 0, reason: 'github_rate_limit' };
    }
    return { action: 'retry', waitMs: Math.max(waitMs, 250), reason: 'github_rate_limit' };
  }
  if (attempt >= 3) {
    return { action: 'stop', waitMs: 0, reason: 'github_rate_limit' };
  }
  const waitMs =
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt;
  if (waitMs > MAX_WAIT_MS) {
    return { action: 'stop', waitMs: 0, reason: 'github_rate_limit' };
  }
  return { action: 'retry', waitMs, reason: 'github_backoff' };
}

function encodePath(path: string): string {
  return path
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
}

export function createGithubClient(
  options: {
    fetchImpl?: typeof fetch;
    token?: string | null;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    /** Pause between code-search calls. GitHub's search API is about 10/minute. */
    searchSpacingMs?: number;
    /** Stop before remaining hits zero so later sources are skipped, not failed. */
    minRemaining?: number;
    /** Hard cap for this process. Further calls stop once instead of erroring each source. */
    requestBudget?: number;
    /** Previous repo pins, keyed `owner/repo`. A matching ETag returns the pin on 304. */
    savedPins?: Record<string, PublisherPin>;
    /**
     * Epoch ms. A link add must return or queue inside this budget, so a rate-limit
     * sleep or a slow call throws SkillScanTimeout instead of waiting.
     */
    deadlineAt?: number;
    /** Called for each REST read GitHub did not serve on its first attempt. */
    onRefusal?: (event: GithubRefusalEvent) => void;
  } = {},
): GithubClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const searchSpacingMs = options.searchSpacingMs ?? 6500;
  const minRemaining = options.minRemaining ?? MIN_REMAINING;
  const requestBudget = options.requestBudget ?? DEFAULT_REQUEST_BUDGET;
  const api = createGithubApiReader({
    fetchImpl,
    token: options.token,
    onRefusal: options.onRefusal,
  });
  // GitHub counts anonymous reads against the caller's IP address, apart from
  // the token's limit, so each keeps its own state.
  const limits: Record<GithubCredential, RateLimitState> = {
    token: rateLimitState(),
    anonymous: rateLimitState(),
  };
  const primary = options.token ? limits.token : limits.anonymous;
  let lastSearchAt = 0;
  let used = 0;
  let rawFetches = 0;
  const pins = new Map<string, PublisherPin>(
    Object.entries(options.savedPins ?? {}).map(([key, pin]) => [key.toLowerCase(), pin]),
  );

  function timeLeft(): number | null {
    if (options.deadlineAt === undefined) {
      return null;
    }
    return options.deadlineAt - now();
  }

  function assertTime(): void {
    const left = timeLeft();
    if (left !== null && left <= 0) {
      throw new SkillScanTimeout();
    }
  }

  function nearDeadline(): boolean {
    return timeLeft() !== null && now() >= (options.deadlineAt ?? 0) - 500;
  }

  function limitSpent(limit: RateLimitState): boolean {
    return (
      limit.stopped ||
      (limit.remaining !== null &&
        limit.remaining <= 0 &&
        (limit.resetAtMs === null || limit.resetAtMs > now()))
    );
  }

  async function pause(waitMs: number): Promise<void> {
    const left = timeLeft();
    if (left !== null && waitMs >= left) {
      throw new SkillScanTimeout();
    }
    await sleep(Math.max(waitMs, 250));
  }

  async function request(
    url: string,
    accept: string,
    etag?: string | null,
  ): Promise<{ status: number; headers: Headers; body: Buffer }> {
    let attempt = 0;
    let fallbackTried = false;
    for (;;) {
      assertTime();
      const limit = limits[api.credentialFor(url)];
      const anonymousFallback = limit !== primary;
      if (limit.stopped) {
        throw new GithubRateLimitError(limit.stopError, { anonymousFallback });
      }
      if (used >= requestBudget) {
        primary.stopped = true;
        primary.stopError = 'github_request_budget';
        throw new GithubRateLimitError(primary.stopError);
      }
      // The anonymous limit is small, so a fallback may use all of it.
      if (limit.remaining !== null && limit.remaining <= (anonymousFallback ? 0 : minRemaining)) {
        const left = timeLeft();
        if (left !== null) {
          throw new SkillScanTimeout();
        }
        const waitMs =
          limit.resetAtMs === null ? MAX_WAIT_MS + 1 : Math.max(0, limit.resetAtMs - now());
        if (waitMs > MAX_WAIT_MS) {
          limit.stopped = true;
          limit.stopError = 'github_rate_limit';
          throw new GithubRateLimitError(limit.stopError, { anonymousFallback });
        }
        await pause(waitMs);
        limit.remaining = null;
        continue;
      }
      const headers: Record<string, string> = {
        accept,
        'user-agent': 'UnisoulSkillsIngest/1.0',
        'x-github-api-version': '2022-11-28',
      };
      if (etag) {
        headers['if-none-match'] = etag;
      }
      let result: GithubApiResult;
      try {
        result = await api.get(url, {
          headers,
          signal: () => {
            const budgetMs = timeLeft();
            return AbortSignal.timeout(
              budgetMs === null ? 30_000 : Math.max(250, Math.min(8_000, budgetMs)),
            );
          },
          allowFallback:
            !fallbackTried && used + 1 < requestBudget && !limitSpent(limits.anonymous),
        });
      } catch (error) {
        if (nearDeadline()) {
          throw new SkillScanTimeout();
        }
        throw error;
      }
      if (result.fallbackThrew && nearDeadline()) {
        throw new SkillScanTimeout();
      }
      for (const made of result.attempts) {
        if (made.status !== 304) {
          used += 1;
        }
        const state = limits[made.credential];
        const left = numericHeader(made.headers, 'x-ratelimit-remaining');
        if (Number.isFinite(left)) {
          state.remaining = left;
        }
        const resetSec = numericHeader(made.headers, 'x-ratelimit-reset');
        if (Number.isFinite(resetSec) && resetSec > 0) {
          state.resetAtMs = resetSec * 1000;
        }
      }
      fallbackTried ||= result.attempts.length > 1 || result.fallbackThrew;
      const response = result.response;
      const decision = rateLimitDecision(response.status, response.headers, attempt, now());
      if (decision.action === 'retry') {
        attempt += 1;
        await pause(decision.waitMs);
        continue;
      }
      const body = Buffer.from(await response.arrayBuffer());
      if (decision.action === 'stop') {
        limit.stopped = true;
        limit.stopError = decision.reason;
        throw new GithubRateLimitError(limit.stopError, { anonymousFallback });
      }
      return { status: response.status, headers: response.headers, body };
    }
  }

  async function getJson<T>(url: string): Promise<T> {
    const response = await request(url, 'application/vnd.github+json');
    if (response.status < 200 || response.status >= 300) {
      throw new GithubRequestError(
        response.status,
        `GitHub ${response.status} for ${url.split('?')[0]}`,
      );
    }
    return JSON.parse(response.body.toString('utf8')) as T;
  }

  return {
    get stopped() {
      return primary.stopped;
    },
    get requestsUsed() {
      return used;
    },
    get rawFetches() {
      return rawFetches;
    },
    pins() {
      return Object.fromEntries(pins);
    },
    async getRepo(owner: string, repo: string): Promise<GithubRepoPin> {
      const key = `${owner}/${repo}`.toLowerCase();
      const saved = pins.get(key);
      const repoUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
      const metaResponse = await request(repoUrl, 'application/vnd.github+json', saved?.repoEtag);
      const repoEtag = metaResponse.headers.get('etag');
      if (metaResponse.status === 304 && saved) {
        const commitUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(saved.defaultBranch)}`;
        const commitResponse = await request(
          commitUrl,
          'application/vnd.github+json',
          saved.commitEtag,
        );
        if (commitResponse.status === 304) {
          const pin = { ...saved, repoEtag: repoEtag ?? saved.repoEtag };
          pins.set(key, pin);
          return pin;
        }
        if (commitResponse.status < 200 || commitResponse.status >= 300) {
          throw new GithubRequestError(
            commitResponse.status,
            `GitHub ${commitResponse.status} for ${owner}/${repo}`,
          );
        }
        const commit = JSON.parse(commitResponse.body.toString('utf8')) as { sha?: string };
        if (!commit.sha || !/^[0-9a-f]{40}$/i.test(commit.sha)) {
          throw new GithubRequestError(502, `GitHub commit SHA missing for ${owner}/${repo}`);
        }
        const pin: PublisherPin = {
          ...saved,
          commitSha: commit.sha,
          repoEtag: repoEtag ?? saved.repoEtag,
          commitEtag: commitResponse.headers.get('etag'),
        };
        pins.set(key, pin);
        return pin;
      }
      if (metaResponse.status < 200 || metaResponse.status >= 300) {
        throw new GithubRequestError(
          metaResponse.status,
          `GitHub ${metaResponse.status} for ${repoUrl}`,
        );
      }
      const meta = JSON.parse(metaResponse.body.toString('utf8')) as {
        default_branch?: string;
        license?: { spdx_id?: string | null } | null;
        stargazers_count?: unknown;
        forks_count?: unknown;
      };
      const branch = meta.default_branch || 'main';
      const commitUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(branch)}`;
      const commitResponse = await request(commitUrl, 'application/vnd.github+json');
      if (commitResponse.status < 200 || commitResponse.status >= 300) {
        throw new GithubRequestError(
          commitResponse.status,
          `GitHub ${commitResponse.status} for ${commitUrl.split('?')[0]}`,
        );
      }
      const commit = JSON.parse(commitResponse.body.toString('utf8')) as { sha?: string };
      if (!commit.sha || !/^[0-9a-f]{40}$/i.test(commit.sha)) {
        throw new GithubRequestError(502, `GitHub commit SHA missing for ${owner}/${repo}`);
      }
      const spdx = meta.license?.spdx_id?.trim() || null;
      const licenseSpdx =
        spdx && spdx.toUpperCase() !== 'NOASSERTION' && spdx.toUpperCase() !== 'OTHER'
          ? spdx
          : null;
      const stars =
        typeof meta.stargazers_count === 'number' &&
        Number.isFinite(meta.stargazers_count) &&
        meta.stargazers_count >= 0
          ? Math.floor(meta.stargazers_count)
          : null;
      const forks =
        typeof meta.forks_count === 'number' &&
        Number.isFinite(meta.forks_count) &&
        meta.forks_count >= 0
          ? Math.floor(meta.forks_count)
          : null;
      const pin: PublisherPin = {
        defaultBranch: branch,
        commitSha: commit.sha,
        licenseSpdx,
        stars,
        forks,
        repoEtag,
        commitEtag: commitResponse.headers.get('etag'),
      };
      pins.set(key, pin);
      return pin;
    },
    async getTree(owner: string, repo: string, sha: string, prefix?: string) {
      const load = async (treeSha: string, recursive: boolean) => {
        const query = recursive ? '?recursive=1' : '';
        return getJson<{
          truncated?: boolean;
          tree?: { path?: string; type?: string; sha?: string; size?: number; mode?: string }[];
        }>(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(treeSha)}${query}`,
        );
      };
      const toEntries = (
        tree: {
          truncated?: boolean;
          tree?: { path?: string; type?: string; sha?: string; size?: number; mode?: string }[];
        },
        root: string,
      ) => {
        const entries: GithubTreeEntry[] = [];
        for (const item of tree.tree ?? []) {
          if (
            !item.path ||
            !item.sha ||
            (item.type !== 'blob' && item.type !== 'tree' && item.type !== 'commit')
          ) {
            continue;
          }
          entries.push({
            path: root ? `${root}/${item.path}` : item.path,
            type: item.type,
            sha: item.sha,
            size: typeof item.size === 'number' ? item.size : undefined,
            ...(typeof item.mode === 'string' ? { mode: item.mode } : {}),
          });
        }
        return { entries, truncated: Boolean(tree.truncated) };
      };
      const normalized = prefix?.replace(/^\.\//, '').replace(/\/+$/, '') ?? '';
      if (!normalized) {
        return toEntries(await load(sha, true), '');
      }
      let current = sha;
      const walked: string[] = [];
      for (const segment of normalized.split('/')) {
        const level = toEntries(await load(current, false), '');
        const next = level.entries.find((entry) => entry.type === 'tree' && entry.path === segment);
        if (!next) {
          return { entries: [], truncated: false };
        }
        current = next.sha;
        walked.push(segment);
      }
      return toEntries(await load(current, true), walked.join('/'));
    },
    async getBlob(owner: string, repo: string, sha: string): Promise<Buffer> {
      const response = await request(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(sha)}`,
        'application/vnd.github.raw',
      );
      if (response.status < 200 || response.status >= 300) {
        throw new GithubRequestError(
          response.status,
          `GitHub blob ${response.status} ${sha.slice(0, 12)}`,
        );
      }
      return response.body;
    },
    async readFile(owner: string, repo: string, sha: string, path: string): Promise<Buffer | null> {
      assertTime();
      rawFetches += 1;
      const url = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(sha)}/${encodePath(path)}`;
      const left = timeLeft();
      const timeoutMs = left === null ? 30_000 : Math.max(250, Math.min(8_000, left));
      let response: Response;
      try {
        response = await fetchImpl(url, {
          headers: { 'user-agent': 'UnisoulSkillsIngest/1.0' },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (nearDeadline()) {
          throw new SkillScanTimeout();
        }
        throw error;
      }
      if (response.status < 200 || response.status >= 300) {
        return null;
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async readArchive(
      owner: string,
      repo: string,
      sha: string,
      wanted: ReadonlySet<string>,
      limits: RepoArchiveLimits = DEFAULT_REPO_ARCHIVE_LIMITS,
    ): Promise<Map<string, Buffer> | null> {
      assertTime();
      if (!/^[0-9a-f]{40}$/i.test(sha)) {
        // Only a resolved commit is read, never a moving branch name.
        return null;
      }
      rawFetches += 1;
      const left = timeLeft();
      const timeoutMs = left === null ? 120_000 : Math.max(250, left);
      let response: Response;
      try {
        response = await fetchImpl(codeloadTarballUrl(owner, repo, sha), {
          headers: { 'user-agent': 'UnisoulSkillsIngest/1.0' },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        if (nearDeadline()) {
          throw new SkillScanTimeout();
        }
        return null;
      }
      if (response.status < 200 || response.status >= 300 || !response.body) {
        return null;
      }
      const declared = Number(response.headers.get('content-length') ?? '');
      if (Number.isFinite(declared) && declared > limits.maxCompressedBytes) {
        await response.body.cancel().catch(() => undefined);
        return null;
      }
      try {
        return await extractWantedFromTarGz(
          response.body as unknown as AsyncIterable<Uint8Array>,
          wanted,
          { limits, assertTime },
        );
      } catch (error) {
        if (error instanceof SkillScanTimeout) {
          throw error;
        }
        if (nearDeadline()) {
          throw new SkillScanTimeout();
        }
        return null;
      }
    },
    async searchSkillRepos(org: string) {
      const elapsed = now() - lastSearchAt;
      if (lastSearchAt > 0 && elapsed < searchSpacingMs) {
        await pause(searchSpacingMs - elapsed);
      }
      lastSearchAt = now();
      if (!options.token) {
        throw new GithubRequestError(401, 'GitHub code search requires GITHUB_TOKEN');
      }
      const query = `filename:SKILL.md org:${org}`;
      const payload = await getJson<{
        items?: { path?: string; repository?: { name?: string; owner?: { login?: string } } }[];
      }>(`https://api.github.com/search/code?q=${encodeURIComponent(query)}&per_page=50`);
      const repos = new Map<string, { owner: string; repo: string; paths: string[] }>();
      for (const item of payload.items ?? []) {
        const owner = item.repository?.owner?.login;
        const repo = item.repository?.name;
        if (!owner || !repo) {
          continue;
        }
        const key = `${owner}/${repo}`.toLowerCase();
        const current = repos.get(key) ?? { owner, repo, paths: [] };
        if (item.path) {
          current.paths.push(item.path);
        }
        repos.set(key, current);
      }
      return [...repos.values()];
    },
  };
}

export function blobShaForPath(
  entries: readonly GithubTreeEntry[],
  path: string,
): GithubTreeEntry | undefined {
  return entries.find((entry) => entry.type === 'blob' && entry.path === path);
}

/** Path helper kept for tests that build raw content URLs. */
export function githubContentsPath(owner: string, repo: string, path: string, sha: string): string {
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(sha)}`;
}
