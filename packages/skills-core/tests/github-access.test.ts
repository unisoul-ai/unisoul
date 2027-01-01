import { describe, expect, it } from 'vitest';
import {
  classifyGithubRefusal,
  createGithubApiReader,
  createGithubClient,
  GithubRateLimitError,
  GithubRequestError,
  SkillScanTimeout,
  type GithubRefusalEvent,
} from '../src/github.js';

const TOKEN = 'test-token-value';
const SHA = 'a'.repeat(40);
const REPO = 'https://api.github.com/repos/acme/skills';
const healthy = { 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': '2000' };
const json = (body: unknown, status = 200, headers: Record<string, string> = healthy) =>
  new Response(JSON.stringify(body), { status, headers });

interface Call {
  url: string;
  authorized: boolean;
}

function server(handler: (call: Call, index: number) => Response) {
  const calls: Call[] = [];
  const events: GithubRefusalEvent[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const authorization = new Headers(init?.headers).get('authorization');
    if (authorization) {
      expect(authorization).toBe(`Bearer ${TOKEN}`);
    }
    const call = { url: String(input), authorized: authorization !== null };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return { calls, events, fetchImpl, onRefusal: (event: GithubRefusalEvent) => events.push(event) };
}

/** A public repository with one nested skill. */
function publicRepo(call: Call): Response {
  const path = call.url.replace(REPO, '');
  const trees: Record<string, unknown> = {
    [SHA]: [{ path: 'skills', type: 'tree', sha: 'tree-skills' }],
    'tree-skills': [{ path: 'demo', type: 'tree', sha: 'tree-demo' }],
    'tree-demo?recursive=1': [{ path: 'SKILL.md', type: 'blob', sha: 'blob-skill', size: 5 }],
  };
  if (path === '') return json({ default_branch: 'main', license: { spdx_id: 'MIT' } });
  if (path === '/commits/main') return json({ sha: SHA });
  if (path === '/git/blobs/blob-skill') return new Response('skill', { headers: healthy });
  const tree = trees[path.replace('/git/trees/', '')];
  return tree ? json({ tree }) : json({ message: 'Not Found' }, 404);
}

describe('classifyGithubRefusal', () => {
  it('separates refused access from rate limits', () => {
    const headers = (init: Record<string, string> = {}) => new Headers(init);
    expect(classifyGithubRefusal(401, headers())).toBe('access_refused');
    expect(classifyGithubRefusal(404, headers())).toBe('access_refused');
    expect(classifyGithubRefusal(403, headers(healthy))).toBe('access_refused');
    expect(classifyGithubRefusal(403, headers())).toBe('access_refused');
    expect(classifyGithubRefusal(403, headers({ 'x-ratelimit-remaining': '0' }))).toBe(
      'rate_limited',
    );
    expect(classifyGithubRefusal(403, headers({ 'retry-after': '60' }))).toBe('rate_limited');
    expect(
      classifyGithubRefusal(403, headers(healthy), 'You have exceeded a secondary rate limit.'),
    ).toBe('rate_limited');
    expect(classifyGithubRefusal(429, headers())).toBe('rate_limited');
    expect(classifyGithubRefusal(500, headers())).toBe('error');
  });
});

describe('createGithubApiReader', () => {
  it.each([401, 403, 404])(
    'reads public data anonymously after a %i for the token',
    async (status) => {
      const github = server((call) => (call.authorized ? json({}, status) : json({ id: 1 })));
      const api = createGithubApiReader({ token: TOKEN, ...github });
      const first = await api.get(REPO);
      expect(first.credential).toBe('anonymous');
      expect(await first.response.json()).toEqual({ id: 1 });
      await api.get(`${REPO}/commits/main`);
      expect(github.calls.map((call) => call.authorized)).toEqual([true, false, false]);
      expect(github.events).toEqual([
        {
          status,
          reason: 'access_refused',
          owner: 'acme',
          repo: 'skills',
          authenticated: true,
          fallback: 'succeeded',
          fallbackStatus: 200,
          fallbackRateLimited: false,
        },
      ]);
    },
  );

  it('remembers the fallback per repository', async () => {
    const github = server((call) => (call.authorized ? json({}, 404) : json({})));
    const api = createGithubApiReader({ token: TOKEN, ...github });
    await api.get(REPO);
    expect(api.credentialFor(`${REPO}/git/blobs/x`)).toBe('anonymous');
    expect(api.credentialFor('https://api.github.com/repos/ACME/Skills')).toBe('anonymous');
    expect(api.credentialFor('https://api.github.com/repos/acme/other')).toBe('token');
  });

  it('returns the original refusal when the anonymous read fails too', async () => {
    const github = server((call) => json({}, call.authorized ? 403 : 404));
    const api = createGithubApiReader({ token: TOKEN, ...github });
    const result = await api.get(REPO);
    expect(result.response.status).toBe(403);
    expect(api.credentialFor(REPO)).toBe('token');
    expect(github.calls).toHaveLength(2);
    expect(github.events[0]).toMatchObject({ fallback: 'failed', fallbackStatus: 404 });
  });

  it('does not retry a rate limit, a search or a server error', async () => {
    const cases: [string, Response][] = [
      [REPO, json({}, 429)],
      [REPO, json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9' })],
      [REPO, json({}, 403, { ...healthy, 'retry-after': '30' })],
      [REPO, json({ message: 'secondary rate limit' }, 403)],
      [REPO, json({}, 500)],
      ['https://api.github.com/search/code?q=x', json({}, 403)],
    ];
    for (const [url, response] of cases) {
      const github = server(() => response);
      const result = await createGithubApiReader({ token: TOKEN, ...github }).get(url);
      expect(result.response).toBe(response);
      expect(github.calls).toHaveLength(1);
      expect(github.events[0]?.fallback).toBe('not_tried');
    }
  });

  it('sends the token to api.github.com over https only', async () => {
    const github = server(() => json({}));
    const api = createGithubApiReader({ token: TOKEN, ...github });
    for (const url of [
      'https://raw.githubusercontent.com/acme/skills/HEAD/README.md',
      'https://api.github.com.example.com/repos/acme/skills',
      'http://api.github.com/repos/acme/skills',
    ]) {
      await api.get(url);
    }
    expect(github.calls.every((call) => !call.authorized)).toBe(true);
  });
});

describe('createGithubClient with a token the organization refuses', () => {
  it('scans a nested folder and only tries the token once', async () => {
    const github = server((call) => (call.authorized ? json({}, 403) : publicRepo(call)));
    const client = createGithubClient({ token: TOKEN, ...github });
    const pin = await client.getRepo('acme', 'skills');
    expect(pin).toMatchObject({ commitSha: SHA, licenseSpdx: 'MIT' });
    const tree = await client.getTree('acme', 'skills', SHA, 'skills/demo');
    expect(tree.entries.map((entry) => entry.path)).toEqual(['skills/demo/SKILL.md']);
    expect((await client.getBlob('acme', 'skills', 'blob-skill')).toString()).toBe('skill');
    expect(github.calls.filter((call) => call.authorized)).toHaveLength(1);
    expect(github.events).toHaveLength(1);
    expect(client.requestsUsed).toBe(github.calls.length);
  });

  it('still refuses a private or missing repository', async () => {
    const github = server(() => json({}, 404));
    const client = createGithubClient({ token: TOKEN, ...github });
    const error = await client.getRepo('acme', 'private').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GithubRequestError);
    expect((error as GithubRequestError).status).toBe(404);
    expect(github.calls.map((call) => call.authorized)).toEqual([true, false]);
    expect(client.stopped).toBe(false);
  });

  it('tries anonymously once, then gives up when access stays refused', async () => {
    const github = server(() => json({}, 403, {}));
    const client = createGithubClient({ token: TOKEN, sleep: async () => undefined, ...github });
    await expect(client.getRepo('acme', 'private')).rejects.toBeInstanceOf(GithubRateLimitError);
    expect(github.calls.filter((call) => !call.authorized)).toHaveLength(1);
  });

  it('never leaves the token to get around its rate limit', async () => {
    const github = server(() =>
      json({}, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '999999999999' }),
    );
    const client = createGithubClient({ token: TOKEN, ...github });
    await expect(client.getRepo('acme', 'skills')).rejects.toBeInstanceOf(GithubRateLimitError);
    expect(github.calls).toEqual([{ url: REPO, authorized: true }]);
    expect(client.stopped).toBe(true);
  });

  it('keeps the anonymous limit apart from the token limit', async () => {
    const spent = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '999999999999' };
    const github = server((call) => {
      if (call.url.includes('/repos/acme/other')) {
        return call.url.includes('/commits/') ? json({ sha: SHA }) : json({});
      }
      return call.authorized ? json({}, 404) : json({ default_branch: 'main' }, 200, spent);
    });
    const client = createGithubClient({ token: TOKEN, ...github });
    const error = await client.getRepo('acme', 'skills').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GithubRateLimitError);
    expect((error as GithubRateLimitError).anonymousFallback).toBe(true);
    expect(client.stopped).toBe(false);
    await expect(client.getRepo('acme', 'other')).resolves.toMatchObject({ commitSha: SHA });
    // The spent anonymous limit is not tried again for a third repository.
    const before = github.calls.length;
    await expect(client.getRepo('acme', 'third')).rejects.toBeInstanceOf(GithubRequestError);
    expect(github.calls.slice(before).map((call) => call.authorized)).toEqual([true]);
  });

  it('uses the last anonymous requests instead of holding back the token headroom', async () => {
    const github = server((call) => {
      if (call.authorized) return json({}, 404);
      const response = publicRepo(call);
      response.headers.set('x-ratelimit-remaining', '5');
      return response;
    });
    const client = createGithubClient({ token: TOKEN, ...github });
    await expect(client.getRepo('acme', 'skills')).resolves.toMatchObject({ commitSha: SHA });
  });

  it('hands a link add to the queue when the anonymous limit runs out mid-scan', async () => {
    const github = server((call) =>
      call.authorized
        ? json({}, 404)
        : json({ default_branch: 'main' }, 200, {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': '2000',
          }),
    );
    const client = createGithubClient({
      token: TOKEN,
      now: () => 1_000,
      deadlineAt: 20_000,
      ...github,
    });
    await expect(client.getRepo('acme', 'skills')).rejects.toBeInstanceOf(SkillScanTimeout);
  });

  it('never reports the token', async () => {
    const github = server((call) => json({ echoed: TOKEN }, call.authorized ? 403 : 404));
    const client = createGithubClient({ token: TOKEN, sleep: async () => undefined, ...github });
    await client.getRepo('acme', 'skills').catch(() => undefined);
    expect(github.events.length).toBeGreaterThan(0);
    expect(JSON.stringify(github.events)).not.toContain(TOKEN);
  });
});
