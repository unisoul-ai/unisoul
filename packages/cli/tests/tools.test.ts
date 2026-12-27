import { describe, expect, it } from 'vitest';
import { inspectTool, localToolRegistry, searchTools, type Fetcher } from '@unisoul-ai/tools';
import type { FetchLike } from '@unisoul-ai/tools/client';
import { HELP, runCli, type CliIo } from '../src/index.js';

const KEY = 'unisoul_live_test_123';
const ENV = { UNISOUL_API_KEY: KEY };
const HTML =
  '<html lang="en"><head><title>A\u001b[31m title</title></head><body><h1>Hi</h1></body></html>';

/** Serves one page and never touches the network. */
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

async function run(argv: string[], env: CliIo['env'] = {}, fetch: FetchLike = noNetwork) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(['tools', ...argv], {
    stdout: (text) => void (stdout += text),
    stderr: (text) => void (stderr += text),
    cwd: '/',
    env,
    fetch,
    toolFetcher,
  });
  expect(stdout + stderr).not.toContain(KEY);
  return { code, stdout, stderr, json: () => JSON.parse(stdout) };
}

/** The hosted API, answering from the local catalog plus one hosted-only tool. */
function hosted() {
  const calls: { url: string; body: unknown }[] = [];
  const definition = { ...inspectTool('seo_page_audit').tool, id: 'rank_report', local: false };
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, body: init?.body === undefined ? undefined : JSON.parse(init.body) });
    expect(init?.headers?.authorization).toBe(`Bearer ${KEY}`);
    switch (url.split('/').pop()) {
      case 'search':
        return Response.json({ results: searchTools('links') });
      case 'inspect':
        return Response.json({ tool: definition });
      case 'run':
        return Response.json({ run_id: 'run_7', result: { rows: [1, 2] } });
      default:
        return Response.json({
          period_start: '2026-01-01',
          period_end: '2026-02-01',
          runs: 3,
          run_limit: 100,
          by_tool: [{ tool_id: 'rank_report', runs: 3 }],
        });
    }
  };
  return { fetch, calls };
}

describe('unisoul tools, local', () => {
  it.each([
    ['without a key', [], {}],
    ['with --local and a key', ['--local'], ENV],
  ])('searches, inspects and runs %s', async (_name, flags, env) => {
    const search = await run(['search', 'broken', 'links', ...flags], env);
    expect(search.code).toBe(0);
    expect(search.stdout).toMatch(/^Mode: local .*\nlink_health_check /);

    const inspect = await run(['inspect', 'seo_page_audit', ...flags], env);
    expect(inspect.stdout).toMatch(/^Mode: local/);
    expect(inspect.stdout).toContain('url (string, required)');

    const audit = await run(['run', 'seo_page_audit', '--url', 'acme.example', ...flags], env);
    expect(audit.code).toBe(0);
    expect(audit.stdout).toMatch(/^Mode: local/);
    expect(audit.stdout).toMatch(/Score: \d+\/100/);
    expect(audit.stdout).toContain('Fix: ');
    expect(audit.stdout).not.toContain('\u001b');
  });

  it('prints the mode in --json', async () => {
    const search = (await run(['search', '--json'])).json();
    expect(search.mode).toBe('local');
    expect(search.results).toHaveLength(localToolRegistry.list().length);
    expect((await run(['inspect', 'seo_page_audit', '--json'])).json()).toEqual({
      mode: 'local',
      tool: JSON.parse(JSON.stringify(inspectTool('seo_page_audit').tool)),
    });
    const input = JSON.stringify({ url: 'acme.example' });
    const result = (await run(['run', 'seo_page_audit', '--input', input, '--json'])).json();
    expect(result).toMatchObject({ mode: 'local', result: { target: 'https://acme.example/' } });
  });

  it('filters by --category and --limit', async () => {
    expect((await run(['search', '--category', 'nope'])).stdout).toContain('No tools found.');
    expect((await run(['search', '--limit', '2', '--json'])).json().results).toHaveLength(2);
  });

  it.each([
    ['without a key', [], {}],
    ['with --local', ['--local'], ENV],
  ])('says a hosted-only tool needs a key %s', async (_name, flags, env) => {
    const result = await run(['run', 'rank_report', '--input', '{}', ...flags], env);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('needs a Unisoul API key');
  });

  it('needs a key for usage', async () => {
    const result = await run(['usage']);
    expect([result.code, result.stdout]).toEqual([1, '']);
    expect(result.stderr).toContain('needs a Unisoul API key');
  });

  it('reports bad tool input as an error, and bad flags as usage errors', async () => {
    const bad = await run(['run', 'seo_page_audit', '--input', '{"link":1}']);
    expect([bad.code, bad.stderr.includes('input.url is required')]).toEqual([1, true]);
    for (const argv of [
      [],
      ['frob'],
      ['inspect'],
      ['inspect', 'a', 'b'],
      ['run', 'seo_page_audit'],
      ['run', 'seo_page_audit', '--url', 'a.example', '--input', '{}'],
      ['run', 'seo_page_audit', '--input', '[1]'],
      ['run', 'seo_page_audit', '--input', '{'],
      ['search', '--limit', '0'],
      ['usage', '--local'],
    ]) {
      expect((await run(argv)).code, argv.join(' ')).toBe(2);
    }
  });
});

describe('unisoul tools, hosted', () => {
  it('uses the API when a key is set, and says so', async () => {
    const { fetch, calls } = hosted();
    const all = [
      await run(['search', 'links', '--category', 'seo'], ENV, fetch),
      await run(['inspect', 'rank_report'], ENV, fetch),
      await run(['run', 'rank_report', '--url', 'acme.example'], ENV, fetch),
      await run(['usage'], ENV, fetch),
    ];
    for (const result of all) {
      expect(result.code).toBe(0);
      expect(result.stdout).toMatch(/^Mode: hosted/);
    }
    expect(all[2]?.stdout).toContain('Run: run_7');
    expect(all[3]?.stdout).toContain('Runs: 3 of 100');
    expect(calls).toEqual([
      {
        url: 'https://api.unisoul.ai/v1/tools/search',
        body: { query: 'links', category: 'seo' },
      },
      { url: 'https://api.unisoul.ai/v1/tools/inspect', body: { tool_id: 'rank_report' } },
      {
        url: 'https://api.unisoul.ai/v1/tools/run',
        body: { tool_id: 'rank_report', input: { url: 'acme.example' } },
      },
      { url: 'https://api.unisoul.ai/v1/tools/usage', body: undefined },
    ]);
    const json = await run(['usage', '--json'], ENV, fetch);
    expect(json.json()).toMatchObject({ mode: 'hosted', runs: 3 });
  });

  it('takes the origin from --api-url, then UNISOUL_API_URL', async () => {
    const { fetch, calls } = hosted();
    const env = { ...ENV, UNISOUL_API_URL: 'https://env.example' };
    await run(['usage'], env, fetch);
    await run(['usage', '--api-url', 'https://flag.example/'], env, fetch);
    expect(calls.map((call) => call.url)).toEqual([
      'https://env.example/v1/tools/usage',
      'https://flag.example/v1/tools/usage',
    ]);
  });

  it.each([
    [401, {}, 'unauthorized'],
    [403, {}, 'forbidden'],
    [429, { 'retry-after': '12' }, 'Try again in 12 seconds'],
  ])('reports HTTP %i without a stack trace', async (status, headers, text) => {
    const result = await run(
      ['search'],
      ENV,
      async () => new Response(JSON.stringify({ error: { message: KEY } }), { status, headers }),
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(text);
    expect(result.stderr).not.toContain('    at ');
  });

  it('reports a network failure', async () => {
    const result = await run(['search'], ENV, async () => {
      throw new TypeError('fetch failed');
    });
    expect([result.code, result.stderr.includes('network_error')]).toEqual([1, true]);
  });
});

it('is in the help', () => {
  for (const text of ['tools search', 'tools inspect', 'tools run', 'tools usage', '--api-url']) {
    expect(HELP).toContain(text);
  }
});
