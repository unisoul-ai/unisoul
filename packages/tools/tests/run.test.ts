import { describe, expect, it } from 'vitest';
import {
  DEFAULT_USER_AGENT,
  inspectTool,
  localToolRegistry,
  runToolLocal,
  validateSchema,
  type ToolRunResult,
} from '../src/index.js';
import {
  BROWSER_USER_AGENT,
  parseSitemap,
  SNAPSHOT_WEIGHTS,
  type SiteSnapshotData,
} from '../src/seo/index.js';
import { BAD_PAGE, fixtureFetcher, GOOD_PAGE, ids, SPA_PAGE } from './helpers.js';

const TEXT = { 'content-type': 'text/plain' };
const urlset = (...urls: string[]) =>
  `<?xml version="1.0"?><urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;

/** A healthy small site. Tests override single URLs. */
const site = (): Record<string, Parameters<typeof fixtureFetcher>[0][string]> => ({
  'https://acme.example/': GOOD_PAGE.replaceAll('acme.example/guide', 'acme.example/'),
  'https://acme.example/guide': GOOD_PAGE,
  'https://acme.example/shop': GOOD_PAGE.replaceAll('acme.example/guide', 'acme.example/shop'),
  'https://source.example/study': 'ok',
  'https://acme.example/robots.txt': {
    headers: TEXT,
    body: 'User-agent: *\nDisallow: /cart\nSitemap: https://acme.example/sitemap.xml',
  },
  'https://acme.example/llms.txt': {
    headers: TEXT,
    body: '# Acme\n> Kettles.\n- [Guide](https://acme.example/guide)',
  },
  'https://acme.example/sitemap.xml': urlset(
    'https://acme.example/',
    'https://acme.example/guide',
    'https://acme.example/shop',
  ),
});

const run = (id: string, url: string, routes = site(), extra = {}) => {
  const { fetcher, requests } = fixtureFetcher(routes);
  return { result: runToolLocal(id, { url, ...extra }, { fetcher }), requests };
};
const snapshot = async (routes = site(), extra = {}) => {
  const { result, requests } = run(
    'seo_site_snapshot',
    'https://acme.example/guide',
    routes,
    extra,
  );
  return { result: (await result) as unknown as ToolRunResult<SiteSnapshotData>, requests };
};

describe('runToolLocal', () => {
  it.each(localToolRegistry.list().map((t) => t.id))(
    '%s returns output that matches its schema, for good and bad pages',
    async (id) => {
      const schema = inspectTool(id).tool.output_schema;
      for (const body of [GOOD_PAGE, BAD_PAGE, SPA_PAGE, '']) {
        const routes = { ...site(), 'https://acme.example/': body };
        const result = await run(id, 'https://acme.example/', routes).result;
        expect(validateSchema(schema, JSON.parse(JSON.stringify(result)), 'output')).toEqual([]);
        expect(result.tool_id).toBe(id);
      }
    },
  );

  it.each(localToolRegistry.list().map((t) => t.id))(
    '%s scores the healthy site 100',
    async (id) => {
      const result = await run(id, 'https://acme.example/').result;
      expect([result.score, ids(result)]).toEqual([100, []]);
    },
  );

  it('records fetch metadata and the final URL', async () => {
    const routes = {
      'https://acme.example/old': {
        body: GOOD_PAGE,
        finalUrl: 'https://acme.example/guide',
        redirects: [{ url: 'https://acme.example/old', status: 301 }],
      },
    };
    const result = await run('seo_page_audit', 'acme.example/old', routes).result;
    expect(result.target).toBe('https://acme.example/guide');
    expect(result.fetches).toEqual([
      {
        url: 'https://acme.example/old',
        final_url: 'https://acme.example/guide',
        status: 200,
        redirects: [{ url: 'https://acme.example/old', status: 301 }],
        content_type: 'text/html; charset=utf-8',
        bytes: Buffer.byteLength(GOOD_PAGE),
        truncated: false,
        user_agent: DEFAULT_USER_AGENT,
        error: null,
      },
    ]);
  });

  it('throws when the target cannot be fetched', async () => {
    const routes = { 'https://acme.example/': { error: 'dns_failed' as const } };
    for (const { id } of localToolRegistry.list()) {
      await expect(run(id, 'https://acme.example/', routes).result).rejects.toMatchObject({
        code: 'dns_failed',
      });
    }
  });

  it('stops when the caller cancels', async () => {
    const controller = new AbortController();
    const { fetcher, requests } = fixtureFetcher({
      ...site(),
      'https://acme.example/robots.txt': () => {
        controller.abort();
        return { error: 'network_error' };
      },
    });
    await expect(
      runToolLocal(
        'seo_site_snapshot',
        { url: 'https://acme.example/' },
        { fetcher, signal: controller.signal },
      ),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(requests.length).toBeLessThan(6);
  });
});

describe('aeo_crawler_access run', () => {
  it('sends one browser request and one per crawler, to the final URL', async () => {
    const { result, requests } = run('aeo_crawler_access', 'https://acme.example/guide');
    await result;
    const toPage = requests.filter((r) => r.url === 'https://acme.example/guide');
    expect(toPage[0]?.userAgent).toBe(BROWSER_USER_AGENT);
    expect(toPage).toHaveLength(9);
    expect(new Set(toPage.map((r) => r.userAgent)).size).toBe(9);
    expect(requests).toHaveLength(11);
  });

  it('finds a firewall rule by user agent', async () => {
    const routes = {
      ...site(),
      'https://acme.example/guide': (request: { userAgent?: string }) =>
        /GPTBot|PerplexityBot/.test(request.userAgent ?? '')
          ? { status: 403 }
          : { body: GOOD_PAGE },
    };
    const result = await run('aeo_crawler_access', 'https://acme.example/guide', routes).result;
    expect(result.findings[0]?.evidence).toEqual(['PerplexityBot: HTTP 403', 'GPTBot: HTTP 403']);
  });
});

describe('link_health_check run', () => {
  const links = (n: number) =>
    Array.from({ length: n }, (_, i) => `<a href="/p${i}">x</a>`).join('');

  it('requests at most 50 links, or fewer when asked', async () => {
    const routes = { 'https://acme.example/': links(80) };
    const all = run('link_health_check', 'https://acme.example/', routes);
    await all.result;
    expect(all.requests).toHaveLength(51);
    const few = run('link_health_check', 'https://acme.example/', routes, { max_links: 3 });
    await few.result;
    expect(few.requests).toHaveLength(4);
  });

  it('does not request the page again when it links to itself', async () => {
    const { result, requests } = run('link_health_check', 'https://acme.example/', {
      'https://acme.example/': '<a href="/">Home</a>',
    });
    expect((await result).score).toBe(100);
    expect(requests).toHaveLength(1);
  });
});

describe('parseSitemap', () => {
  it('reads sitemaps, indexes and text lists', () => {
    expect(
      parseSitemap(
        '<urlset><url><loc> https://a.example/?a=1&amp;b=2 </loc><image:image><image:loc>https://a.example/i.png</image:loc></image:image></url><url><loc><![CDATA[https://a.example/c]]></loc></url><url><loc>/relative</loc></url></urlset>',
      ),
    ).toEqual({ kind: 'urlset', urls: ['https://a.example/?a=1&b=2', 'https://a.example/c'] });
    expect(
      parseSitemap(
        '<sitemapindex><sitemap><loc>https://a.example/1.xml</loc></sitemap></sitemapindex>',
      ),
    ).toEqual({ kind: 'index', urls: ['https://a.example/1.xml'] });
    expect(parseSitemap('https://a.example/1\nhttps://a.example/2\n').urls).toHaveLength(2);
    expect(parseSitemap('<html>Not found</html>').kind).toBe('invalid');
    expect(parseSitemap('').kind).toBe('invalid');
  });

  it('stays fast on hostile input', () => {
    const start = performance.now();
    parseSitemap(`<urlset>${'<loc>'.repeat(300_000)}`);
    parseSitemap(`<urlset>${'<loc> '.repeat(300_000)}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('seo_site_snapshot', () => {
  it('has component weights that add up to 100', () => {
    expect(Object.values(SNAPSHOT_WEIGHTS).reduce((a, b) => a + b)).toBe(100);
  });

  it('starts at the home page and returns a shareable summary', async () => {
    const { result } = await snapshot();
    expect(result.target).toBe('https://acme.example/');
    expect(result.data.pages.map((p) => p.url)).toEqual([
      'https://acme.example/',
      'https://acme.example/guide',
      'https://acme.example/shop',
    ]);
    expect(result.data.share).toEqual({
      headline: 'acme.example scores 100/100 for AEO readiness',
      grade: 'A',
      score: 100,
      text: 'acme.example scores 100/100 for AEO readiness (grade A), based on 3 pages. Checked with Unisoul.',
    });
    expect(result.summary).toBe(result.data.share.text);
  });

  it('merges a problem on several pages into one ranked finding', async () => {
    const { result } = await snapshot({
      ...site(),
      'https://acme.example/guide': BAD_PAGE,
      'https://acme.example/shop': BAD_PAGE,
    });
    expect({
      score: result.score,
      components: result.data.components,
      top: result.findings.slice(0, 8).map((f) => [f.id, f.severity, f.impact, f.pages?.length]),
      share: result.data.share.text,
    }).toMatchSnapshot();
    expect(new Set(result.findings.map((f) => `${f.check}:${f.id}`)).size).toBe(
      result.findings.length,
    );
    expect(result.findings.find((f) => f.id === 'noindex')).toMatchObject({
      title: 'The page is set to noindex (2 of 3 pages)',
      pages: ['https://acme.example/guide', 'https://acme.example/shop'],
    });
  });

  it('audits at most 10 pages and 50 links', async () => {
    const urls = Array.from({ length: 40 }, (_, i) => `https://acme.example/p${i}`);
    const routes = site();
    routes['https://acme.example/sitemap.xml'] = urlset(...urls);
    for (const url of urls) {
      const id = url.split('/').pop();
      routes[url] = Array.from({ length: 20 }, (_, i) => `<a href="/${id}/l${i}">x</a>`).join('');
    }
    const { result, requests } = await snapshot(routes);
    expect(result.data.pages).toHaveLength(10);
    expect(requests.filter((r) => /\/l\d+$|study|guide|shop/.test(r.url))).toHaveLength(50);
    expect((await snapshot(routes, { max_pages: 2 })).result.data.pages).toHaveLength(2);
  });

  it('caps the score when AI search crawlers are shut out', async () => {
    const { result } = await snapshot({
      ...site(),
      'https://acme.example/robots.txt': {
        headers: TEXT,
        body: 'User-agent: *\nDisallow: /\nUser-agent: UnisoulToolsBot\nAllow: /\nSitemap: https://acme.example/sitemap.xml',
      },
    });
    expect(result.score).toBe(30);
    expect(result.data.share.grade).toBe('F');
    expect(result.data.pages).toHaveLength(3);
  });

  it('caps the score by the share of pages engines can use', async () => {
    const { result } = await snapshot({
      ...site(),
      'https://acme.example/shop': { error: 'timeout' },
    });
    expect(result.score).toBe(77);
    expect(result.findings[0]).toMatchObject({ id: 'pages_unreachable', impact: 23.3 });
    expect(result.data.failed_pages).toEqual([
      { url: 'https://acme.example/shop', error: 'timeout' },
    ]);
  });

  it('follows a sitemap index and skips other sites, files and disallowed pages', async () => {
    const routes = site();
    routes['https://acme.example/sitemap.xml'] =
      '<sitemapindex><sitemap><loc>https://acme.example/s1.xml</loc></sitemap><sitemap><loc>https://acme.example/sitemap.xml</loc></sitemap></sitemapindex>';
    routes['https://acme.example/s1.xml'] = urlset(
      'https://other.example/x',
      'http://acme.example/plain',
      'https://acme.example/file.pdf',
      'https://acme.example/cart/1',
      'https://acme.example/guide',
    );
    const { result, requests } = await snapshot(routes);
    expect(result.data.pages.map((p) => p.url)).toEqual([
      'https://acme.example/',
      'https://acme.example/guide',
    ]);
    expect(result.data.disallowed_pages).toBe(1);
    expect(requests.some((r) => r.url.includes('/cart'))).toBe(false);
  });

  it('falls back to links on the home page when there is no sitemap', async () => {
    const routes = site();
    delete routes['https://acme.example/sitemap.xml'];
    const { result } = await snapshot(routes);
    expect(result.data.sitemap).toEqual({ found: false, urls: 0 });
    expect(result.data.pages.map((p) => p.url)).toEqual([
      'https://acme.example/',
      'https://acme.example/shop',
    ]);
    expect(ids(result)).toContain('sitemap_not_found');
  });
});
