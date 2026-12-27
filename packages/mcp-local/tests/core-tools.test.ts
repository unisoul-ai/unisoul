import { afterEach, describe, expect, it } from 'vitest';
import { inspectTool, localToolRegistry, type Fetcher } from '@unisoul-ai/tools';
import type { FetchLike } from '@unisoul-ai/tools/client';
import { resolveConfig, TOOL_NAMES } from '../src/index.js';
import { startSession, type Session } from './helpers.js';

const KEY = 'unisoul_live_test_123';
const HTML = '<html lang="en"><head><title>Acme</title></head><body><h1>Hi</h1></body></html>';
const toolFetcher: Fetcher = {
  fetch: async ({ url }) => ({
    url,
    finalUrl: url,
    status: 200,
    headers: { 'content-type': ['text/html'] },
    body: HTML,
    bytes: HTML.length,
    truncated: false,
    redirects: [],
  }),
};
const noNetwork: FetchLike = async (url) => {
  throw new Error(`unexpected request to ${url}`);
};

let session: Session;
const start = async (env = {}, fetch: FetchLike = noNetwork) => {
  session = await startSession({ env, fetch, toolFetcher });
};
afterEach(() => session.close());

describe('tools_search, tools_inspect and tools_run', () => {
  it('are registered under their bare names', async () => {
    await start();
    const list = await session.request('tools/list');
    const names = (list.result?.tools as { name: string }[]).map((tool) => tool.name);
    expect(names.filter((name) => name.startsWith('tools_'))).toEqual([
      'tools_search',
      'tools_inspect',
      'tools_run',
    ]);
    const init = await session.request('initialize', {});
    expect(init.result?.instructions).toContain(TOOL_NAMES.toolsRun);
  });

  it.each([
    ['without a key', {}, {}],
    ['with local=true and a key', { UNISOUL_API_KEY: KEY }, { local: true }],
  ])('work locally %s', async (_name, env, extra) => {
    await start(env);
    const search = await session.call('tools_search', extra);
    expect(search.data).toMatchObject({ mode: 'local', count: localToolRegistry.list().length });
    expect(
      (await session.call('tools_search', { query: 'broken links', ...extra })).data.results[0].id,
    ).toBe('link_health_check');

    const inspect = await session.call('tools_inspect', { tool_id: 'seo_page_audit', ...extra });
    expect(inspect.data).toMatchObject({ mode: 'local', tool: { id: 'seo_page_audit' } });

    const run = await session.call('tools_run', {
      tool_id: 'seo_page_audit',
      input: { url: 'acme.example' },
      ...extra,
    });
    expect(run.isError).toBe(false);
    expect(run.data).toMatchObject({
      mode: 'local',
      result: { tool_id: 'seo_page_audit', target: 'https://acme.example/' },
    });

    const hosted = await session.call('tools_run', { tool_id: 'rank_report', input: {}, ...extra });
    expect(hosted.isError).toBe(true);
    expect(hosted.data.error.code).toBe('api_key_required');
    expect(hosted.data.error.message).toContain('needs a Unisoul API key');
  });

  it('use the hosted API when a key is set', async () => {
    const calls: [string, unknown][] = [];
    await start(
      { UNISOUL_API_KEY: KEY, UNISOUL_API_URL: 'https://hosted.example' },
      async (url, init) => {
        calls.push([url, JSON.parse(init?.body ?? 'null')]);
        expect(init?.headers?.authorization).toBe(`Bearer ${KEY}`);
        const { tool } = inspectTool('seo_page_audit');
        return Response.json({ results: [], tool, result: { rows: [] } });
      },
    );
    const answers = [
      await session.call('tools_search', { query: 'rank', limit: 200 }),
      await session.call('tools_inspect', { tool_id: 'rank_report' }),
      await session.call('tools_run', { tool_id: 'rank_report', input: { q: 1 } }),
    ];
    expect(answers.map((answer) => answer.data.mode)).toEqual(['hosted', 'hosted', 'hosted']);
    expect(calls).toEqual([
      ['https://hosted.example/v1/tools/search', { query: 'rank', limit: 50 }],
      ['https://hosted.example/v1/tools/inspect', { tool_id: 'rank_report' }],
      ['https://hosted.example/v1/tools/run', { tool_id: 'rank_report', input: { q: 1 } }],
    ]);
  });

  it('return rate limits as a tool error, without the key', async () => {
    await start(
      { UNISOUL_API_KEY: KEY },
      async () =>
        new Response(JSON.stringify({ error: { message: `Slow down ${KEY}` } }), {
          status: 429,
          headers: { 'retry-after': '5', 'x-ratelimit-limit': '10' },
        }),
    );
    const reply = await session.call('tools_run', { tool_id: 'x', input: {} });
    expect(reply.isError).toBe(true);
    expect(reply.data.error).toMatchObject({
      code: 'rate_limited',
      details: { retry_after_seconds: 5, limit: 10 },
    });
    expect(JSON.stringify(reply)).not.toContain(KEY);
  });

  it('explain bad arguments', async () => {
    await start();
    const code = async (args: Record<string, unknown>) =>
      (await session.call('tools_run', args)).data.error;
    expect(await code({ tool_id: 'seo_page_audit' })).toMatchObject({ code: 'invalid_arguments' });
    expect(await code({ tool_id: 'seo_page_audit', input: 'x' })).toMatchObject({
      code: 'invalid_arguments',
    });
    expect(await code({ tool_id: 'seo_page_audit', input: {} })).toMatchObject({
      code: 'invalid_input',
      details: { issues: ['input.url is required.'] },
    });
    expect((await session.call('tools_inspect', { tool_id: 'rank_report' })).data.error.code).toBe(
      'tool_not_found',
    );
  });

  it('read their settings from the environment', async () => {
    await start();
    expect(resolveConfig({}).tools).toEqual({ baseUrl: 'https://api.unisoul.ai' });
    expect(resolveConfig({ UNISOUL_API_KEY: KEY }).tools?.apiKey).toBe(KEY);
  });
});
