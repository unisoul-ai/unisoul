import { describe, expect, it } from 'vitest';
import {
  AI_CRAWLERS,
  analyzeCrawlerAccess,
  parseLlmsTxt,
  parseRobots,
  robotsDecision,
  type CrawlerAccessInput,
  type FetchedText,
} from '../src/seo/index.js';
import { ids } from './helpers.js';

const allowed = (robots: string, bot: string, path = '/') =>
  robotsDecision(parseRobots(robots), bot, new URL(path, 'https://acme.example')).allowed;

describe('robots.txt matching', () => {
  it('prefers the group that names the crawler over *', () => {
    const robots = 'User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /';
    expect(allowed(robots, 'GPTBot')).toBe(true);
    expect(allowed(robots, 'ClaudeBot')).toBe(false);
  });

  it('does not mix up crawlers with similar names', () => {
    const robots = 'User-agent: ClaudeBot\nDisallow: /';
    expect(allowed(robots, 'ClaudeBot')).toBe(false);
    expect(allowed(robots, 'Claude-SearchBot')).toBe(true);
  });

  it('ignores case, versions, comments, CR line endings and a byte order mark', () => {
    const robots = '\uFEFFuser-AGENT: gptbot/1.0 # OpenAI\rDISALLOW : /private # secret';
    expect(allowed(robots, 'GPTBot', '/private/x')).toBe(false);
    expect(allowed(robots, 'GPTBot', '/public')).toBe(true);
  });

  it('shares rules between consecutive user-agent lines, across other fields', () => {
    const robots =
      'User-agent: GPTBot\nCrawl-delay: 5\n\nUser-agent: CCBot\nSitemap: https://a.example/s.xml\nDisallow: /';
    expect(allowed(robots, 'GPTBot')).toBe(false);
    expect(allowed(robots, 'CCBot')).toBe(false);
  });

  it('merges separate groups for the same crawler', () => {
    const robots =
      'User-agent: GPTBot\nDisallow: /a\n\nUser-agent: *\nDisallow: /c\n\nUser-agent: GPTBot\nDisallow: /b';
    expect(allowed(robots, 'GPTBot', '/a')).toBe(false);
    expect(allowed(robots, 'GPTBot', '/b')).toBe(false);
    expect(allowed(robots, 'GPTBot', '/c')).toBe(true);
  });

  it('treats an empty Disallow as no rule, and ends the agent list with it', () => {
    const robots = 'User-agent: GPTBot\nDisallow:\nUser-agent: *\nDisallow: /';
    expect(allowed(robots, 'GPTBot')).toBe(true);
    expect(allowed(robots, 'CCBot')).toBe(false);
  });

  it('ignores rules before any user-agent line', () => {
    expect(allowed('Disallow: /\nUser-agent: *\nDisallow: /x', 'GPTBot')).toBe(true);
  });

  it.each([
    ['Disallow: /\nAllow: /blog', '/blog/post', true],
    ['Allow: /blog\nDisallow: /blog/drafts', '/blog/drafts/1', false],
    ['Disallow: /page\nAllow: /page', '/page', true],
    ['Disallow: /*.pdf$', '/files/a.pdf', false],
    ['Disallow: /*.pdf$', '/files/a.pdf?x=1', true],
    ['Disallow: /*.pdf', '/files/a.pdf?x=1', false],
    ['Disallow: /*?', '/a?b=1', false],
    ['Disallow: /*?', '/a', true],
    ['Disallow: /$', '/', false],
    ['Disallow: /$', '/a', true],
    ['Disallow: /a*b*c$', '/a-b-b-c', false],
    ['Disallow: /a*b*c$', '/a-c-b', true],
    ['Disallow: *', '/anything', false],
    ['Disallow: /fish*', '/fishing', false],
    ['Disallow: /Fish', '/fish', true],
    ['Disallow: /caf\u00e9', '/caf%C3%A9/menu', false],
    ['Disallow: /caf%c3%a9', '/caf\u00e9', false],
    ['Disallow: /%7Euser', '/~user', false],
    ['Disallow: /', '/robots.txt', true],
  ])('%s against %s', (rules, path, expected) => {
    expect(allowed(`User-agent: *\n${rules}`, 'GPTBot', path)).toBe(expected);
  });

  it('handles hostile wildcard patterns quickly', () => {
    const start = performance.now();
    allowed(`User-agent: *\nDisallow: /${'*a'.repeat(5000)}b$`, 'GPTBot', `/${'a'.repeat(20000)}`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('parseLlmsTxt', () => {
  it('accepts the documented layout', () => {
    expect(
      parseLlmsTxt('# Acme\n\n> Kettles.\n\n## Docs\n\n- [Guide](https://acme.example/g): How to'),
    ).toEqual({ title: 'Acme', summary: 'Kettles.', sections: ['Docs'], links: 1, problems: [] });
  });
  it('lists what is wrong', () => {
    expect(parseLlmsTxt('Welcome\n- [Guide](/g)').problems).toEqual([
      'The first line is not an H1 (# Site name).',
      'There is no summary line starting with ">".',
      'Links that are not full URLs: /g.',
    ]);
  });
});

const text = (body: string, status = 200, headers = {}): FetchedText => ({ status, headers, body });
const PAGE = text('<!doctype html><title>Acme</title>');
const GOOD_ROBOTS = 'User-agent: *\nAllow: /\nSitemap: https://acme.example/sitemap.xml';
const GOOD_LLMS = '# Acme\n> Kettles.\n- [Guide](https://acme.example/g)';

function access(overrides: Partial<CrawlerAccessInput> = {}) {
  return analyzeCrawlerAccess({
    url: 'https://acme.example/guide',
    robots: text(GOOD_ROBOTS),
    llms: text(GOOD_LLMS),
    baseline: PAGE,
    probes: probes(() => PAGE),
    ...overrides,
  });
}
function probes(answer: (name: string) => FetchedText) {
  return Object.fromEntries(
    AI_CRAWLERS.filter((c) => c.userAgent !== null).map((c) => [c.name, answer(c.name)]),
  );
}

describe('analyzeCrawlerAccess', () => {
  it('gives an open site full marks', () => {
    const result = access();
    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.data.crawlers.map((c) => c.name).sort()).toEqual([
      'Bingbot',
      'CCBot',
      'ChatGPT-User',
      'Claude-SearchBot',
      'ClaudeBot',
      'GPTBot',
      'Google-Extended',
      'OAI-SearchBot',
      'PerplexityBot',
    ]);
    expect(result.data.crawlers.find((c) => c.name === 'Google-Extended')?.http).toBe('not_tested');
  });

  it('caps a site that shuts every AI search crawler out', () => {
    const result = access({
      robots: text('User-agent: *\nDisallow: /'),
      llms: text('', 404),
      probes: probes(() => text('', 403)),
    });
    expect({
      score: result.score,
      findings: result.findings.map((f) => [f.id, f.severity, f.impact]),
    }).toMatchSnapshot();
    expect(result.score).toBeLessThanOrEqual(30);
  });

  it('weighs training crawlers less than search crawlers', () => {
    const block = (bot: string) =>
      access({ robots: text(`${GOOD_ROBOTS}\n\nUser-agent: ${bot}\nDisallow: /`) });
    const training = block('GPTBot');
    const search = block('OAI-SearchBot');
    expect(training.findings[0]).toMatchObject({
      id: 'crawler_blocked_gptbot',
      severity: 'low',
      evidence: ['line 6: Disallow: /'],
    });
    expect(search.findings[0]?.severity).toBe('high');
    expect(search.score).toBeLessThan(training.score);
  });

  it('spots a firewall that only refuses some crawlers', () => {
    const result = access({
      probes: probes((name) => (name.startsWith('Claude') ? text('', 403) : PAGE)),
    });
    expect(result.findings[0]).toMatchObject({
      id: 'cdn_blocks_crawlers',
      severity: 'critical',
      evidence: ['Claude-SearchBot: HTTP 403', 'ClaudeBot: HTTP 403'],
    });
  });

  it('recognizes challenge pages served with a 200 status, and dropped connections', () => {
    const challenge = access({ probes: probes(() => text('<title>Just a moment...</title>')) });
    expect(ids(challenge)).toEqual(['cdn_blocks_crawlers']);
    const header = access({
      probes: probes(() => text('', 200, { 'cf-mitigated': ['challenge'] })),
    });
    expect(ids(header)).toEqual(['cdn_blocks_crawlers']);
    const dropped = { ...text(''), status: null, error: 'network_error' as const };
    expect(ids(access({ probes: probes(() => dropped) }))).toEqual(['cdn_blocks_crawlers']);
  });

  it('draws no conclusion from rate limits, timeouts or a page that fails for browsers too', () => {
    const slow = { ...text(''), status: null, error: 'timeout' as const };
    for (const result of [
      access({ probes: probes(() => text('', 429)) }),
      access({ probes: probes(() => slow) }),
      access({ baseline: text('', 403), probes: probes(() => text('', 403)) }),
    ]) {
      expect(result.findings).toEqual([]);
      expect(result.checks.find((c) => c.id === 'cdn_blocking')?.status).toBe('not_applicable');
    }
  });

  it('treats a 404 robots.txt as open and a server error as closed', () => {
    const missing = access({ robots: text('Not found', 404) });
    expect(ids(missing)).toEqual(['sitemap_not_referenced', 'robots_txt_missing']);
    const failing = access({ robots: text('', 503) });
    expect(failing.findings[0]).toMatchObject({ id: 'robots_txt_unavailable', impact: 70 });
    expect(failing.score).toBeLessThanOrEqual(30);
    expect(failing.data.crawlers.every((c) => !c.robots_allowed)).toBe(true);
  });

  it('does not accept an app shell as robots.txt or llms.txt', () => {
    const shell = text('<!doctype html><div id=root></div>', 200, {
      'content-type': ['text/html'],
    });
    expect(ids(access({ robots: shell, llms: shell })).sort()).toEqual([
      'llms_txt_missing',
      'robots_txt_is_html',
      'sitemap_not_referenced',
    ]);
  });

  it('accepts a plain robots.txt sent with an HTML content type', () => {
    const robots = text(GOOD_ROBOTS, 200, { 'content-type': ['text/html'] });
    expect(access({ robots }).score).toBe(100);
  });

  it('flags relative sitemap lines and lines that are not rules', () => {
    const result = access({ robots: text('User-agent: *\nAllow: /\nSitemap: /sitemap.xml\noops') });
    expect(ids(result)).toEqual(['sitemap_reference_invalid', 'robots_txt_invalid_lines']);
  });
});
