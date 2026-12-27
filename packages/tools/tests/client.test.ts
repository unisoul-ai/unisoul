import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createToolRegistry, inspectTool, searchTools, type ToolDefinition } from '../src/index.js';
import {
  createToolsAccess,
  createToolsClient,
  DEFAULT_TOOLS_API_URL,
  resolveToolsSettings,
  ToolsAuthError,
  ToolsForbiddenError,
  ToolsNetworkError,
  ToolsRateLimitError,
  type FetchLike,
} from '../src/client/index.js';
import { fixtureFetcher, GOOD_PAGE } from './helpers.js';

const KEY = 'unisoul_live_test_123';
const { tool } = inspectTool('seo_page_audit');
const USAGE = {
  period_start: '2026-01-01T00:00:00Z',
  period_end: '2026-02-01T00:00:00Z',
  runs: 3,
  run_limit: null,
  by_tool: [{ tool_id: 'seo_page_audit', runs: 3 }],
};

function api(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn<FetchLike>(
    async () =>
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }),
  );
}
const client = (fetch: FetchLike, extra = {}) =>
  createToolsClient({ apiKey: KEY, fetch, ...extra });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a failure');
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (error: any) => error,
  );
/** Everything a caller could print about an error. */
const everything = (error: Error) =>
  `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;

afterEach(() => vi.useRealTimers());

describe('ToolsClient requests', () => {
  it('sends each call to its endpoint with the key as a bearer token', async () => {
    const calls: [string, unknown, unknown][] = [];
    const answers: Record<string, unknown> = {
      search: { results: searchTools('links') },
      inspect: { tool },
      run: { run_id: 'run_1', result: { ok: true } },
      usage: USAGE,
    };
    const fetch: FetchLike = async (url, init) => {
      calls.push([`${init?.method} ${url}`, init?.body && JSON.parse(init.body), init?.headers]);
      expect(init?.redirect).toBe('error');
      return Response.json(answers[url.split('/').pop() ?? '']);
    };
    const c = client(fetch, { userAgent: 'test/1' });
    expect(await c.search({ query: 'links', limit: 2 })).toEqual(answers.search);
    expect(await c.inspect({ tool_id: tool.id })).toEqual(answers.inspect);
    expect(await c.run({ tool_id: tool.id, input: { url: 'a.example' } })).toEqual(answers.run);
    expect(await c.usage()).toEqual(USAGE);

    expect(calls.map(([call, body]) => [call, body])).toEqual([
      [`POST ${DEFAULT_TOOLS_API_URL}/v1/tools/search`, { query: 'links', limit: 2 }],
      [`POST ${DEFAULT_TOOLS_API_URL}/v1/tools/inspect`, { tool_id: tool.id }],
      [
        `POST ${DEFAULT_TOOLS_API_URL}/v1/tools/run`,
        { tool_id: tool.id, input: { url: 'a.example' } },
      ],
      [`GET ${DEFAULT_TOOLS_API_URL}/v1/tools/usage`, undefined],
    ]);
    for (const [, , headers] of calls) {
      expect(headers).toMatchObject({ authorization: `Bearer ${KEY}`, 'user-agent': 'test/1' });
    }
  });

  it('takes https origins, and http only for this machine', () => {
    const base = (baseUrl: string) => client(api(200, {}), { baseUrl }).baseUrl;
    expect(base('https://api.example/')).toBe('https://api.example');
    expect(base('http://localhost:8787')).toBe('http://localhost:8787');
    for (const bad of ['http://api.example', 'nope', 'ftp://a.example', 'https://u:p@a.example']) {
      expect(() => base(bad)).toThrow(expect.objectContaining({ code: 'invalid_base_url' }));
    }
  });

  it('refuses an empty or malformed key without repeating it', () => {
    expect(() => createToolsClient({ apiKey: ' ' })).toThrow(ToolsAuthError);
    try {
      createToolsClient({ apiKey: 'secret\nvalue' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ToolsAuthError);
      expect(everything(error as Error)).not.toContain('secret');
    }
  });

  it('does not show the key when the client is printed', () => {
    const c = client(api(200, {}));
    expect(JSON.stringify(c)).not.toContain(KEY);
    expect(Object.values(c)).not.toContain(KEY);
  });

  it('works with the built-in fetch, and does not follow a redirect with the key', async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === '/v1/tools/usage') res.end(JSON.stringify(USAGE));
      else res.writeHead(307, { location: '/elsewhere' }).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const c = createToolsClient({ apiKey: KEY, baseUrl: `http://127.0.0.1:${port}` });
      expect(await c.usage()).toEqual(USAGE);
      expect(await failure(c.search())).toBeInstanceOf(ToolsNetworkError);
      expect(seen).toEqual(['GET /v1/tools/usage', 'POST /v1/tools/search']);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('ToolsClient errors', () => {
  it('raises ToolsAuthError for 401 and removes an echoed key', async () => {
    const body = {
      error: { code: 'bad_key', message: `Key ${KEY} is revoked.`, details: { key: KEY, n: 1 } },
    };
    const error = await failure(client(api(401, body, { 'x-request-id': 'req_1' })).usage());
    expect(error).toBeInstanceOf(ToolsAuthError);
    expect(error).toMatchObject({
      status: 401,
      code: 'unauthorized',
      requestId: 'req_1',
      details: { key: '[redacted]', n: 1 },
    });
    expect(error.message).toBe('Key [redacted] is revoked. Check UNISOUL_API_KEY.');
    expect(everything(error)).not.toContain(KEY);
  });

  it('raises ToolsForbiddenError for 403', async () => {
    const error = await failure(client(api(403, 'nope')).search());
    expect(error).toBeInstanceOf(ToolsForbiddenError);
    expect(error).toMatchObject({ status: 403, code: 'forbidden' });
  });

  it.each(['x-ratelimit', 'ratelimit'])('reads Retry-After and %s-* headers', async (prefix) => {
    const headers = {
      'retry-after': '30',
      [`${prefix}-limit`]: '100',
      [`${prefix}-remaining`]: '0',
      [`${prefix}-reset`]: '1767225600',
    };
    const error = await failure(client(api(429, {}, headers)).search());
    expect(error).toBeInstanceOf(ToolsRateLimitError);
    const { 'retry-after': _, ...raw } = headers;
    const info = {
      retry_after_seconds: 30,
      limit: 100,
      remaining: 0,
      reset: 1767225600,
      headers: raw,
    };
    expect(error).toMatchObject({ status: 429, code: 'rate_limited' });
    expect(error.rateLimit).toEqual(info);
    expect(error.details).toEqual(info);
    expect(error.message).toContain('Try again in 30 seconds.');
  });

  it('reads Retry-After dates, structured RateLimit headers and missing headers', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') });
    const dated = await failure(
      client(
        api(429, {}, { 'retry-after': 'Thu, 01 Jan 2026 00:01:30 GMT', ratelimit: '"d";r=0;t=9' }),
      ).search(),
    );
    expect(dated.rateLimit).toMatchObject({
      retry_after_seconds: 90,
      limit: null,
      headers: { ratelimit: '"d";r=0;t=9' },
    });
    const bare = await failure(client(api(429, '')).search());
    expect(bare.rateLimit).toEqual({
      retry_after_seconds: null,
      limit: null,
      remaining: null,
      reset: null,
      headers: {},
    });
  });

  it('keeps the code of other API errors, and has one when there is no body', async () => {
    const body = { error: { code: 'tool_not_found', message: 'No such tool.' } };
    expect(await failure(client(api(404, body)).inspect({ tool_id: 'x' }))).toMatchObject({
      status: 404,
      code: 'tool_not_found',
      message: 'No such tool.',
    });
    expect(await failure(client(api(502, '<html>')).usage())).toMatchObject({ code: 'http_502' });
  });

  it('rejects answers that do not match the contract', async () => {
    const bad = client(api(200, { results: [{ id: 1 }] }));
    for (const call of [
      bad.search(),
      bad.inspect({ tool_id: 'x' }),
      bad.run({ tool_id: 'x', input: {} }),
      bad.usage(),
      client(api(200, 'not json')).usage(),
    ]) {
      expect(await failure(call)).toMatchObject({ code: 'invalid_response' });
    }
  });

  it('wraps network failures without the key', async () => {
    const error = await failure(
      client(async () => {
        throw new TypeError('fetch failed', { cause: new Error(`ECONNREFUSED ${KEY}`) });
      }).search(),
    );
    expect(error).toBeInstanceOf(ToolsNetworkError);
    expect(error).toMatchObject({ status: 0, code: 'network_error' });
    expect(error.message).toContain('ECONNREFUSED [redacted]');
    expect(everything(error)).not.toContain(KEY);
  });

  it('says when the caller cancelled', async () => {
    const signal = AbortSignal.abort();
    const error = await failure(
      client(async (_url, init) => {
        init?.signal?.throwIfAborted();
        return new Response();
      }).search({}, { signal }),
    );
    expect(error.code).toBe('aborted');
  });
});

describe('createToolsAccess', () => {
  const HOSTED: ToolDefinition = { ...tool, id: 'hosted_rank_report', local: false };
  const registry = createToolRegistry([tool, HOSTED]);
  const never: FetchLike = async () => {
    throw new Error('must not call the API');
  };

  it('reads settings from the environment', () => {
    expect(resolveToolsSettings({ UNISOUL_API_KEY: ' ' })).toEqual({
      baseUrl: DEFAULT_TOOLS_API_URL,
    });
    expect(
      resolveToolsSettings({ UNISOUL_API_KEY: ` ${KEY}\n`, UNISOUL_API_URL: 'https://b.example' }),
    ).toEqual({ apiKey: KEY, baseUrl: 'https://b.example' });
  });

  it.each([
    ['without a key', {}],
    ['when asked, even with a key', { apiKey: KEY, local: true }],
  ])('is local %s', async (_name, options) => {
    const { fetcher } = fixtureFetcher({ 'https://acme.example/guide': GOOD_PAGE });
    const access = createToolsAccess({ ...options, fetch: never, fetcher, registry });
    expect(access.mode).toBe('local');
    const found = await access.search();
    expect([found.mode, found.results.map((r) => r.id)]).toEqual(['local', ['seo_page_audit']]);
    expect(await access.inspect(tool.id)).toEqual({ mode: 'local', tool });
    const run = await access.run({ tool_id: tool.id, input: { url: 'acme.example/guide' } });
    expect(run).toMatchObject({ mode: 'local', result: { score: 100 } });
    for (const id of [HOSTED.id, 'not_in_this_catalog']) {
      const error = await failure(access.run({ tool_id: id, input: {} }));
      expect(error.code).toBe('api_key_required');
      expect(error.message).toContain('needs a Unisoul API key');
    }
    expect((await failure(access.inspect('nope'))).code).toBe('tool_not_found');
  });

  it('is hosted with a key, and the API cannot relabel the mode', async () => {
    const access = createToolsAccess({
      apiKey: KEY,
      fetch: api(200, { mode: 'local', result: { score: 1 } }),
    });
    expect(await access.run({ tool_id: 'x', input: {} })).toEqual({
      mode: 'hosted',
      result: { score: 1 },
    });
  });
});
