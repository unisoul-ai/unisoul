import {
  DEFAULT_USER_AGENT,
  FetchError,
  parsePublicUrl,
  type Fetcher,
  type FetchErrorCode,
  type FetchRequest,
  type FetchResponse,
} from '../fetcher.js';
import type { FetchMetadata, ToolRunResult } from '../types.js';
import { analyzeContentReadiness, type ContentReadinessData } from './content-readiness.js';
import {
  AI_CRAWLERS,
  analyzeCrawlerAccess,
  BROWSER_USER_AGENT,
  readRobots,
  type CrawlerAccessData,
  type CrawlerAccessInput,
  type FetchedText,
} from './crawler-access.js';
import { TOOL_VERSION, type SeoToolId } from './definitions.js';
import {
  analyzeLinkHealth,
  linksToCheck,
  MAX_LINKS,
  type LinkHealthData,
  type LinkResponse,
} from './link-health.js';
import { analyzeSeoPage, type SeoPageData } from './page-audit.js';
import { header, pageLinks, parsePage, sameSite, type PageContent } from './page.js';
import { robotsDecision } from './robots.js';
import type { Analysis } from './scorecard.js';
import { parseSitemap } from './sitemap.js';
import { analyzeSiteSnapshot, MAX_PAGES, type SiteSnapshotData } from './snapshot.js';
import { analyzeStructuredData, type StructuredDataData } from './structured-data.js';

export interface ToolContext {
  fetcher: Fetcher;
  signal?: AbortSignal | undefined;
}

type Attempt = { ok: true; response: FetchResponse } | { ok: false; error: FetchError };

/** Fetches for one run and keeps a record of each request, in the order they started. */
class Session {
  readonly fetches: FetchMetadata[] = [];

  constructor(private readonly context: ToolContext) {}

  /** Throws only when the caller cancelled the run. */
  async attempt(url: string, options: Omit<FetchRequest, 'url' | 'signal'> = {}): Promise<Attempt> {
    const { signal } = this.context;
    const meta: FetchMetadata = {
      url,
      final_url: null,
      status: null,
      redirects: [],
      content_type: null,
      bytes: 0,
      truncated: false,
      user_agent: options.userAgent ?? DEFAULT_USER_AGENT,
      error: null,
    };
    this.fetches.push(meta);
    try {
      const response = await this.context.fetcher.fetch({
        url,
        ...options,
        ...(signal ? { signal } : {}),
      });
      meta.final_url = response.finalUrl;
      meta.status = response.status;
      meta.redirects = response.redirects.map((r) => ({ url: r.url, status: r.status }));
      meta.content_type = header(response.headers, 'content-type') ?? null;
      meta.bytes = response.bytes;
      meta.truncated = response.truncated;
      return { ok: true, response };
    } catch (cause) {
      const error =
        cause instanceof FetchError
          ? cause
          : new FetchError('network_error', 'The request failed.', url);
      if (signal?.aborted || error.code === 'aborted') {
        throw new FetchError('aborted', 'The run was cancelled.', url);
      }
      meta.redirects = error.redirects.map((r) => ({ url: r.url, status: r.status }));
      meta.error = error.code;
      return { ok: false, error };
    }
  }

  async page(url: string): Promise<PageContent> {
    const result = await this.attempt(url);
    if (!result.ok) throw result.error;
    return toPage(result.response);
  }

  async text(
    url: string,
    options: { userAgent?: string; maxBytes?: number } = {},
  ): Promise<FetchedText> {
    const result = await this.attempt(url, { ...options, accept: '*/*' });
    if (!result.ok) return { status: null, headers: {}, body: '', error: result.error.code };
    const { status, headers, body } = result.response;
    return { status, headers, body };
  }
}

function toPage(response: FetchResponse): PageContent {
  return {
    url: response.finalUrl,
    requestedUrl: response.url,
    status: response.status,
    headers: response.headers,
    html: response.body,
    redirects: response.redirects,
  };
}

/** Runs `work` over the items, a few at a time, and keeps their order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await work(items[i] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function finish<TData extends object>(
  id: SeoToolId,
  target: string,
  analysis: Analysis<TData>,
  session: Session,
  summary?: string,
): ToolRunResult<TData> {
  const { score, findings, checks, data } = analysis;
  const count = findings.filter((f) => f.impact > 0).length;
  const top = findings.find((f) => f.impact > 0);
  return {
    tool_id: id,
    tool_version: TOOL_VERSION,
    target,
    score,
    summary:
      summary ??
      (top
        ? `Score ${score}/100 with ${count} thing${count === 1 ? '' : 's'} to improve. Biggest: ${top.title}.`
        : `Score ${score}/100. Nothing to fix.`),
    findings,
    checks,
    data,
    fetches: session.fetches,
  };
}

/** A tool that fetches one page and analyzes it. */
function pageTool<TData extends object>(
  id: SeoToolId,
  analyze: (page: PageContent) => Analysis<TData>,
) {
  return async (input: { url: string }, context: ToolContext): Promise<ToolRunResult<TData>> => {
    const session = new Session(context);
    const page = await session.page(parsePublicUrl(input.url).href);
    return finish(id, page.url, analyze(page), session);
  };
}

export const runSeoPageAudit = pageTool<SeoPageData>('seo_page_audit', analyzeSeoPage);
export const runStructuredDataCheck = pageTool<StructuredDataData>(
  'structured_data_check',
  analyzeStructuredData,
);
export const runContentReadiness = pageTool<ContentReadinessData>(
  'aeo_content_readiness',
  analyzeContentReadiness,
);

const PROBE_BYTES = 64 * 1024;

async function collectAccess(session: Session, url: string): Promise<CrawlerAccessInput> {
  const first = await session.attempt(url, {
    userAgent: BROWSER_USER_AGENT,
    maxBytes: PROBE_BYTES,
  });
  if (!first.ok) throw first.error;
  const { finalUrl, status, headers, body } = first.response;
  const [robots, llms] = await Promise.all([
    session.text(new URL('/robots.txt', finalUrl).href),
    session.text(new URL('/llms.txt', finalUrl).href),
  ]);
  const testable = AI_CRAWLERS.filter((c) => c.userAgent !== null);
  const probes = await mapLimit(testable, 3, (crawler) =>
    session.text(finalUrl, { userAgent: crawler.userAgent ?? '', maxBytes: PROBE_BYTES }),
  );
  return {
    url: finalUrl,
    robots,
    llms,
    baseline: { status, headers, body },
    probes: Object.fromEntries(testable.map((c, i) => [c.name, probes[i] as FetchedText])),
  };
}

export async function runCrawlerAccess(
  input: { url: string },
  context: ToolContext,
): Promise<ToolRunResult<CrawlerAccessData>> {
  const session = new Session(context);
  const access = await collectAccess(session, parsePublicUrl(input.url).href);
  return finish('aeo_crawler_access', access.url, analyzeCrawlerAccess(access), session);
}

const pageAsLink = (page: PageContent): LinkResponse => ({
  status: page.status,
  error: null,
  finalUrl: page.url,
  redirects: page.redirects ?? [],
});

/** Requests each URL once and adds the answers to `known`. Only the status matters. */
async function checkLinks(
  session: Session,
  urls: readonly string[],
  known: Map<string, LinkResponse>,
): Promise<void> {
  const answers = await mapLimit(urls, 5, async (url): Promise<LinkResponse> => {
    const result = await session.attempt(url, { maxBytes: 1024 });
    if (result.ok) {
      const { status, finalUrl, redirects } = result.response;
      return { status, error: null, finalUrl, redirects };
    }
    const error: FetchErrorCode = result.error.code;
    return { status: null, error, finalUrl: null, redirects: result.error.redirects };
  });
  urls.forEach((url, i) => known.set(url, answers[i] as LinkResponse));
}

export async function runLinkHealth(
  input: { url: string; max_links?: number },
  context: ToolContext,
): Promise<ToolRunResult<LinkHealthData>> {
  const session = new Session(context);
  const page = await session.page(parsePublicUrl(input.url).href);
  const known = new Map([[page.url, { ...pageAsLink(page), redirects: [] }]]);
  const max = Math.min(input.max_links ?? MAX_LINKS, MAX_LINKS);
  const urls = linksToCheck(page, Infinity)
    .map((l) => l.url)
    .filter((url) => !known.has(url))
    .slice(0, max);
  await checkLinks(session, urls, known);
  return finish('link_health_check', page.url, analyzeLinkHealth(page, known), session);
}

const NOT_A_PAGE =
  /\.(pdf|xml|txt|json|csv|zip|gz|jpe?g|png|gif|webp|avif|svg|ico|mp[34]|webm|mov|css|js|woff2?)$/i;
const MAX_SITEMAP_FETCHES = 5;

/** Page URLs from the sitemaps in robots.txt, or from /sitemap.xml when it lists none. */
async function sitemapUrls(
  session: Session,
  home: URL,
  listed: readonly string[],
): Promise<{ found: boolean; urls: string[] }> {
  const queue = listed.length > 0 ? listed.slice(0, 3) : [new URL('/sitemap.xml', home).href];
  const seen = new Set<string>();
  const urls: string[] = [];
  let found = false;
  for (let next = queue.shift(); next && seen.size < MAX_SITEMAP_FETCHES; next = queue.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const file = await session.text(next);
    if (file.status === null || file.status < 200 || file.status >= 300) continue;
    const sitemap = parseSitemap(file.body);
    if (sitemap.kind === 'invalid') continue;
    found = true;
    if (sitemap.kind === 'index') queue.push(...sitemap.urls);
    else urls.push(...sitemap.urls);
  }
  return { found, urls };
}

export async function runSiteSnapshot(
  input: { url: string; max_pages?: number },
  context: ToolContext,
): Promise<ToolRunResult<SiteSnapshotData>> {
  const session = new Session(context);
  const max = Math.min(input.max_pages ?? MAX_PAGES, MAX_PAGES);
  const home = await session.page(new URL('/', parsePublicUrl(input.url)).href);
  const homeUrl = new URL(home.url);
  const access = await collectAccess(session, home.url);
  const robots = readRobots(access.robots).file;
  const sitemap = await sitemapUrls(session, homeUrl, robots.sitemaps);

  const source =
    sitemap.urls.length > 0 ? sitemap.urls : pageLinks(parsePage(home)).map((l) => l.url);
  const candidates = new Set<string>();
  for (const value of source) {
    const url = new URL(value);
    url.hash = '';
    if (url.protocol === 'https:' && sameSite(url, homeUrl) && !NOT_A_PAGE.test(url.pathname)) {
      candidates.add(url.href);
    }
  }
  candidates.delete(home.url);
  candidates.delete(home.requestedUrl ?? home.url);
  const allowed = [...candidates].filter(
    (href) => robotsDecision(robots, 'UnisoulToolsBot', new URL(href)).allowed,
  );
  // Pages near the root come first: they usually matter most, and the order stays the same.
  const depth = (href: string) => new URL(href).pathname.split('/').filter(Boolean).length;
  const chosen = allowed.sort((a, b) => depth(a) - depth(b)).slice(0, max - 1);

  const pages = [home];
  const failed: { url: string; error: string }[] = [];
  const known = new Map([
    [home.url, { ...pageAsLink(home), redirects: [] as LinkResponse['redirects'] }],
  ]);
  const attempts = await mapLimit(chosen, 3, (url) => session.attempt(url));
  attempts.forEach((result, i) => {
    const url = chosen[i] as string;
    if (!result.ok) {
      failed.push({ url, error: result.error.code });
      return;
    }
    const page = toPage(result.response);
    known.set(url, pageAsLink(page));
    // Two URLs can lead to one page, and a page can move to another site. Audit neither twice.
    if (sameSite(new URL(page.url), homeUrl) && !pages.some((p) => p.url === page.url)) {
      pages.push(page);
    }
  });

  const links = pages.flatMap((page) => linksToCheck(page, Infinity));
  const urls = [...links.filter((l) => l.internal), ...links.filter((l) => !l.internal)]
    .map((l) => l.url)
    .filter((url) => !known.has(url));
  await checkLinks(session, [...new Set(urls)].slice(0, MAX_LINKS), known);

  const analysis = analyzeSiteSnapshot({
    url: home.url,
    pages,
    failed,
    access,
    links: known,
    sitemap: { found: sitemap.found, urls: sitemap.urls.length },
    disallowed: candidates.size - allowed.length,
  });
  return finish('seo_site_snapshot', home.url, analysis, session, analysis.data.share.text);
}

type Runner = (input: { url: string }, context: ToolContext) => Promise<ToolRunResult>;

const erase = <TData extends object>(
  run: (input: { url: string }, context: ToolContext) => Promise<ToolRunResult<TData>>,
): Runner => run as unknown as Runner;

/** Local implementations by tool id. `runToolLocal` checks the input before calling them. */
export const SEO_TOOL_RUNNERS: Readonly<Record<SeoToolId, Runner>> = {
  seo_page_audit: erase(runSeoPageAudit),
  aeo_crawler_access: erase(runCrawlerAccess),
  structured_data_check: erase(runStructuredDataCheck),
  aeo_content_readiness: erase(runContentReadiness),
  link_health_check: erase(runLinkHealth),
  seo_site_snapshot: erase(runSiteSnapshot),
};
