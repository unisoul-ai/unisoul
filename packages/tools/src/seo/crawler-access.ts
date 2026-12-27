import type { FetchErrorCode, HeaderMap } from '../fetcher.js';
import { header, isHttpUrl } from './page.js';
import { parseRobots, robotsDecision, type RobotsFile } from './robots.js';
import { sample, Scorecard, type Analysis, type Issue } from './scorecard.js';

export interface Crawler {
  name: string;
  operator: string;
  /** `search` crawlers feed answers and citations; `training` crawlers collect model data. */
  purpose: 'search' | 'training';
  weight: number;
  /** Null when the name is only a robots.txt control and never sends requests. */
  userAgent: string | null;
}

const compatible = (rest: string) =>
  `Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ${rest})`;

export const AI_CRAWLERS: readonly Crawler[] = [
  {
    name: 'OAI-SearchBot',
    operator: 'OpenAI',
    purpose: 'search',
    weight: 8,
    userAgent: compatible('OAI-SearchBot/1.0; +https://openai.com/searchbot'),
  },
  {
    name: 'ChatGPT-User',
    operator: 'OpenAI',
    purpose: 'search',
    weight: 6,
    userAgent: compatible('ChatGPT-User/1.0; +https://openai.com/bot'),
  },
  {
    name: 'Claude-SearchBot',
    operator: 'Anthropic',
    purpose: 'search',
    weight: 8,
    userAgent: compatible('Claude-SearchBot/1.0; +https://www.anthropic.com'),
  },
  {
    name: 'PerplexityBot',
    operator: 'Perplexity',
    purpose: 'search',
    weight: 8,
    userAgent: compatible('PerplexityBot/1.0; +https://perplexity.ai/perplexitybot'),
  },
  {
    name: 'Bingbot',
    operator: 'Microsoft',
    purpose: 'search',
    weight: 8,
    userAgent: compatible('bingbot/2.0; +http://www.bing.com/bingbot.htm'),
  },
  {
    name: 'GPTBot',
    operator: 'OpenAI',
    purpose: 'training',
    weight: 4,
    userAgent: compatible('GPTBot/1.2; +https://openai.com/gptbot'),
  },
  {
    name: 'ClaudeBot',
    operator: 'Anthropic',
    purpose: 'training',
    weight: 4,
    userAgent: compatible('ClaudeBot/1.0; +claudebot@anthropic.com'),
  },
  {
    name: 'Google-Extended',
    operator: 'Google',
    purpose: 'training',
    weight: 4,
    userAgent: null,
  },
  {
    name: 'CCBot',
    operator: 'Common Crawl',
    purpose: 'training',
    weight: 2,
    userAgent: 'CCBot/2.0 (https://commoncrawl.org/faq/)',
  },
];

/** Compared with crawler user agents to spot rules that only stop bots. */
export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** A fetched file or probe. `status` is null when no response arrived. */
export interface FetchedText {
  status: number | null;
  headers: HeaderMap;
  body: string;
  error?: FetchErrorCode;
}

export interface CrawlerAccessInput {
  /** Page to test, after redirects. */
  url: string;
  robots: FetchedText;
  llms: FetchedText;
  /** The page fetched with a browser user agent. */
  baseline: FetchedText;
  /** The page fetched once per crawler user agent, keyed by crawler name. */
  probes: Readonly<Record<string, FetchedText>>;
}

export type ProbeOutcome = 'ok' | 'blocked' | 'inconclusive' | 'not_tested';

export interface CrawlerAccessData {
  robots: { status: number | null; state: 'found' | 'missing' | 'unavailable'; groups: number };
  crawlers: {
    name: string;
    operator: string;
    purpose: 'search' | 'training';
    robots_allowed: boolean;
    robots_group: 'specific' | 'wildcard' | 'none';
    robots_rule: string | null;
    http: ProbeOutcome;
    http_status: number | null;
  }[];
  sitemaps: string[];
  llms_txt: { found: boolean; valid: boolean; title: string | null; links: number };
}

const isOk = (f: FetchedText) => f.status !== null && f.status >= 200 && f.status < 300;

/**
 * Many sites answer unknown paths with their HTML app and a 200 status. The body decides,
 * because some servers send a valid text file with an HTML content type.
 */
function isHtmlBody(f: FetchedText): boolean {
  return /^[\s\uFEFF]*</.test(f.body);
}

export interface RobotsAvailability {
  state: 'found' | 'missing' | 'unavailable';
  file: RobotsFile;
}

/** RFC 9309: a 4xx means no rules, while a server error means crawlers must stay away. */
export function readRobots(robots: FetchedText): RobotsAvailability {
  const none: RobotsFile = { groups: [], sitemaps: [], invalidLines: [] };
  if (isOk(robots)) {
    return isHtmlBody(robots)
      ? { state: 'missing', file: none }
      : { state: 'found', file: parseRobots(robots.body) };
  }
  const status = robots.status;
  if (status !== null && status < 500 && status !== 429) return { state: 'missing', file: none };
  return {
    state: 'unavailable',
    file: {
      ...none,
      groups: [{ agents: ['*'], rules: [{ allow: false, path: '/', line: 0 }] }],
    },
  };
}

function isChallenge(f: FetchedText): boolean {
  return (
    header(f.headers, 'cf-mitigated') === 'challenge' ||
    /<title>\s*(just a moment|attention required|access denied|pardon our interruption)/i.test(
      f.body.slice(0, 20_000),
    )
  );
}

/** Compares a crawler's response with the browser's. */
export function probeOutcome(baseline: FetchedText, probe: FetchedText | undefined): ProbeOutcome {
  if (!probe) return 'not_tested';
  if (!isOk(baseline) || isChallenge(baseline)) return 'inconclusive';
  if (isChallenge(probe)) return 'blocked';
  if (isOk(probe)) return 'ok';
  // The probes arrive close together, so a rate limit or server error proves nothing.
  // A dropped connection, on the other hand, is a common way to refuse a bot.
  const { status, error } = probe;
  const unclear =
    status === null
      ? error !== undefined && error !== 'network_error'
      : status === 429 || (status >= 500 && status !== 503);
  return unclear ? 'inconclusive' : 'blocked';
}

export interface LlmsTxt {
  title: string | null;
  summary: string | null;
  sections: string[];
  links: number;
  problems: string[];
}

/** Checks the llms.txt layout: an H1, an optional `>` summary, then H2 sections of links. */
export function parseLlmsTxt(text: string): LlmsTxt {
  const result: LlmsTxt = { title: null, summary: null, sections: [], links: 0, problems: [] };
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const badLinks: string[] = [];
  lines.forEach((line, index) => {
    if (/^#\s+\S/.test(line)) {
      if (index === 0) result.title = line.slice(1).trim();
      else if (result.title !== null) result.problems.push(`A second H1: "${line.slice(0, 80)}".`);
    } else if (line.startsWith('>')) {
      result.summary ??= line.slice(1).trim();
    } else if (/^##\s+\S/.test(line)) {
      result.sections.push(line.slice(2).trim());
    }
    const link = /^[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)/.exec(line);
    if (link?.[2]) {
      result.links += 1;
      if (!isHttpUrl(link[2])) badLinks.push(link[2]);
    }
  });
  if (result.title === null) result.problems.unshift('The first line is not an H1 (# Site name).');
  if (result.summary === null) result.problems.push('There is no summary line starting with ">".');
  if (result.links === 0) result.problems.push('There are no links in the form - [Name](url).');
  if (badLinks.length > 0) {
    result.problems.push(`Links that are not full URLs: ${sample(badLinks, 3).join(', ')}.`);
  }
  return result;
}

/** Whether AI crawlers may read the page, and whether the server lets them. */
export function analyzeCrawlerAccess(input: CrawlerAccessInput): Analysis<CrawlerAccessData> {
  const card = new Scorecard();
  const url = new URL(input.url);
  const { state, file } = readRobots(input.robots);

  const outcomes = AI_CRAWLERS.map((crawler) => {
    const decision = robotsDecision(file, crawler.name, url);
    const probe = crawler.userAgent === null ? undefined : input.probes[crawler.name];
    return { crawler, decision, probe, http: probeOutcome(input.baseline, probe) };
  });
  const search = outcomes.filter((o) => o.crawler.purpose === 'search');
  const allSearchOff = search.every((o) => !o.decision.allowed || o.http === 'blocked');

  const servedHtml = isOk(input.robots) && isHtmlBody(input.robots);
  card.check('robots_txt', 'robots.txt', 5, [
    state === 'unavailable' && {
      id: 'robots_txt_unavailable',
      severity: 'critical',
      loss: 1,
      cap: 30,
      title: 'robots.txt cannot be read',
      detail: `It ${input.robots.status === null ? 'did not respond' : `returns HTTP ${input.robots.status}`}. Crawlers treat that as "do not crawl anything".`,
      fix: 'Serve robots.txt with a 200 status, or a 404 if you have no rules.',
    },
    state === 'missing' && {
      id: servedHtml ? 'robots_txt_is_html' : 'robots_txt_missing',
      severity: 'low',
      loss: 0.6,
      title: servedHtml ? 'robots.txt returns a web page' : 'No robots.txt',
      detail: servedHtml
        ? 'The server answers /robots.txt with HTML, which crawlers cannot use.'
        : 'Crawlers may read everything, but they get no sitemap and no rules from you.',
      fix: 'Publish a plain-text robots.txt that allows the crawlers you want and lists your sitemap.',
    },
    file.invalidLines.length > 0 && {
      id: 'robots_txt_invalid_lines',
      severity: 'low',
      loss: 0.4,
      title: 'robots.txt has lines crawlers ignore',
      detail: 'Some lines are not in the form "field: value".',
      fix: 'Correct or remove them.',
      evidence: sample(file.invalidLines.map((n) => `line ${n}`)),
    },
  ]);

  for (const { crawler, decision } of outcomes) {
    const { rule } = decision;
    const isSearch = crawler.purpose === 'search';
    const issues: Issue[] = [];
    // The robots_txt check already reports an unreadable file, so don't repeat it per crawler.
    if (!decision.allowed && state === 'found') {
      issues.push({
        id: `crawler_blocked_${crawler.name.toLowerCase().replace(/-/g, '_')}`,
        severity: isSearch ? 'high' : 'low',
        loss: 1,
        title: `robots.txt blocks ${crawler.name}`,
        detail: isSearch
          ? `${crawler.operator} uses it to find and cite pages, so this page cannot appear in those answers.`
          : `${crawler.operator} uses it to collect model training data. Blocking it can be a deliberate choice, but it means models learn less about you.`,
        fix: `Add a group for it: "User-agent: ${crawler.name}" then "Allow: ${url.pathname}".`,
        evidence: rule
          ? [`line ${rule.line}: ${rule.allow ? 'Allow' : 'Disallow'}: ${rule.path}`]
          : [],
        ...(isSearch && allSearchOff ? { cap: 30 } : {}),
      });
    }
    const id = `robots_${crawler.name.toLowerCase().replace(/-/g, '_')}`;
    const title = `${crawler.name} allowed by robots.txt`;
    if (state === 'unavailable') card.notApplicable(id, title, crawler.weight);
    else card.check(id, title, crawler.weight, issues);
  }

  const tested = outcomes.filter((o) => o.http === 'ok' || o.http === 'blocked');
  const refused = tested.filter((o) => o.http === 'blocked');
  const cdnTitle = 'Server lets AI crawlers in';
  if (tested.length === 0) {
    card.notApplicable('cdn_blocking', cdnTitle, 20);
  } else {
    const weightOf = (list: typeof outcomes) => list.reduce((s, o) => s + o.crawler.weight, 0);
    card.check('cdn_blocking', cdnTitle, 20, [
      refused.length > 0 && {
        id: 'cdn_blocks_crawlers',
        severity: refused.some((o) => o.crawler.purpose === 'search') ? 'critical' : 'medium',
        loss: weightOf(refused) / weightOf(tested),
        title: `The server refuses ${refused.length} AI crawler${refused.length === 1 ? '' : 's'}`,
        detail:
          'The page loads for a browser but not for these user agents. That usually comes from a CDN or firewall bot rule. The real crawlers may be let in by IP address, so confirm it in your firewall logs.',
        fix: 'In your CDN or firewall, allow these verified bots or turn off the rule that blocks AI crawlers.',
        evidence: refused.map(
          (o) =>
            `${o.crawler.name}: ${o.probe?.status == null ? 'no response' : `HTTP ${o.probe.status}`}`,
        ),
        ...(allSearchOff ? { cap: 30 } : {}),
      },
    ]);
  }

  const badSitemaps = file.sitemaps.filter((s) => !isHttpUrl(s));
  card.check('sitemap_reference', 'Sitemap listed in robots.txt', 8, [
    file.sitemaps.length === 0 && {
      id: 'sitemap_not_referenced',
      severity: 'medium',
      loss: 1,
      title: 'robots.txt does not list a sitemap',
      detail: 'Crawlers that do not know your site have no list of pages to start from.',
      fix: `Add a line such as "Sitemap: ${url.origin}/sitemap.xml".`,
    },
    badSitemaps.length > 0 && {
      id: 'sitemap_reference_invalid',
      severity: 'medium',
      loss: badSitemaps.length === file.sitemaps.length ? 1 : 0.5,
      title: 'Sitemap lines are not full URLs',
      detail: 'Crawlers ignore relative sitemap paths in robots.txt.',
      fix: 'Use the full https:// URL of each sitemap.',
      evidence: sample(badSitemaps),
    },
  ]);

  const llmsFound = isOk(input.llms) && !isHtmlBody(input.llms) && input.llms.body.trim() !== '';
  const llms = llmsFound ? parseLlmsTxt(input.llms.body) : null;
  card.check('llms_txt', 'llms.txt', 7, [
    !llms && {
      id: 'llms_txt_missing',
      severity: 'low',
      loss: 1,
      title: 'No llms.txt',
      detail:
        'llms.txt is a proposed standard that gives language models a short guide to your site. Not every AI service reads it.',
      fix: `Publish ${url.origin}/llms.txt with a "# Name" line, a "> summary" line and links to your key pages.`,
    },
    llms !== null &&
      llms.problems.length > 0 && {
        id: 'llms_txt_invalid',
        severity: 'low',
        loss: llms.title === null || llms.links === 0 ? 0.6 : 0.3,
        title: 'llms.txt does not follow the format',
        detail: 'Tools that read it may miss some of the content.',
        fix: 'Start with "# Name", then "> summary", then "## Section" headings with "- [Page](https://...)" links.',
        evidence: sample(llms.problems),
      },
  ]);

  return card.finish({
    robots: {
      status: input.robots.status,
      state,
      groups: state === 'found' ? file.groups.length : 0,
    },
    crawlers: outcomes.map(({ crawler, decision, probe, http }) => ({
      name: crawler.name,
      operator: crawler.operator,
      purpose: crawler.purpose,
      robots_allowed: decision.allowed,
      robots_group: decision.group,
      robots_rule:
        decision.rule && decision.rule.line > 0
          ? `${decision.rule.allow ? 'Allow' : 'Disallow'}: ${decision.rule.path}`
          : null,
      http,
      http_status: probe?.status ?? null,
    })),
    sitemaps: file.sitemaps.slice(0, 50),
    llms_txt: {
      found: llms !== null,
      valid: llms !== null && llms.problems.length === 0,
      title: llms?.title ?? null,
      links: llms?.links ?? 0,
    },
  });
}
