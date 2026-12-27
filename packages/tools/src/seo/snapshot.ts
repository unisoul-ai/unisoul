import type { Finding, Severity } from '../types.js';
import { analyzeContentReadiness } from './content-readiness.js';
import {
  analyzeCrawlerAccess,
  type CrawlerAccessData,
  type CrawlerAccessInput,
} from './crawler-access.js';
import { analyzeLinkHealth, type LinkResponse } from './link-health.js';
import { analyzeSeoPage } from './page-audit.js';
import type { PageContent } from './page.js';
import { rankFindings, round1, sample, SEVERITY_ORDER, type Analysis } from './scorecard.js';
import { analyzeStructuredData } from './structured-data.js';

export const MAX_PAGES = 10;

export type SnapshotComponent =
  | 'aeo_crawler_access'
  | 'aeo_content_readiness'
  | 'structured_data_check'
  | 'seo_page_audit'
  | 'link_health_check';

/** Share of the overall score. They add up to 100. */
export const SNAPSHOT_WEIGHTS: Readonly<Record<SnapshotComponent, number>> = {
  aeo_crawler_access: 25,
  aeo_content_readiness: 25,
  structured_data_check: 20,
  seo_page_audit: 20,
  link_health_check: 10,
};

export interface SiteSnapshotInput {
  /** Home page URL after redirects. */
  url: string;
  /** Pages that answered, home page first. */
  pages: readonly PageContent[];
  /** Pages that could not be fetched, with the error code. */
  failed: readonly { url: string; error: string }[];
  access: CrawlerAccessInput;
  links: ReadonlyMap<string, LinkResponse>;
  sitemap: { found: boolean; urls: number };
  /** Pages left out because robots.txt disallows this tool. */
  disallowed: number;
}

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';

export interface SiteSnapshotData {
  site: string;
  /** Short and self-contained, so it can be shared without the rest of the report. */
  share: { headline: string; grade: Grade; score: number; text: string };
  components: Record<SnapshotComponent, number>;
  pages: {
    url: string;
    status: number;
    /** False when it returns an error, is noindex, is not HTML or needs JavaScript. */
    usable: boolean;
    scores: Record<Exclude<SnapshotComponent, 'aeo_crawler_access'>, number>;
  }[];
  failed_pages: { url: string; error: string }[];
  sitemap: { found: boolean; urls: number };
  disallowed_pages: number;
  crawler_access: CrawlerAccessData;
}

export function gradeFor(score: number): Grade {
  return score >= 90 ? 'A' : score >= 75 ? 'B' : score >= 60 ? 'C' : score >= 40 ? 'D' : 'F';
}

/** Problems that keep an engine from using a page at all. */
const PAGE_BLOCKERS = new Set(['http_status_error', 'not_html', 'noindex', 'needs_javascript']);

/** Score a site keeps when none of its pages, or no search crawler, is usable. */
const FLOOR = 30;

/**
 * One report over several pages. The score is the weighted mean of the five audits. It is
 * then capped by the share of usable pages, and at 30 when no AI search crawler gets in.
 */
export function analyzeSiteSnapshot(input: SiteSnapshotInput): Analysis<SiteSnapshotData> {
  const site = new URL(input.url).hostname;
  const access = analyzeCrawlerAccess(input.access);
  const perPage = input.pages.map((page) => ({
    page,
    results: {
      aeo_content_readiness: analyzeContentReadiness(page),
      structured_data_check: analyzeStructuredData(page),
      seo_page_audit: analyzeSeoPage(page),
      link_health_check: analyzeLinkHealth(page, input.links),
    },
  }));
  const total = input.pages.length + input.failed.length;

  const mean = (values: number[]) =>
    values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
  const pageMean = (key: keyof (typeof perPage)[number]['results']) =>
    Math.round(mean(perPage.map((p) => p.results[key].score)));
  const components: Record<SnapshotComponent, number> = {
    aeo_crawler_access: access.score,
    aeo_content_readiness: pageMean('aeo_content_readiness'),
    structured_data_check: pageMean('structured_data_check'),
    seo_page_audit: pageMean('seo_page_audit'),
    link_health_check: pageMean('link_health_check'),
  };

  const pages = perPage.map(({ page, results }) => ({
    url: page.url,
    status: page.status,
    usable: !Object.values(results).some((r) => r.findings.some((f) => PAGE_BLOCKERS.has(f.id))),
    scores: {
      aeo_content_readiness: results.aeo_content_readiness.score,
      structured_data_check: results.structured_data_check.score,
      seo_page_audit: results.seo_page_audit.score,
      link_health_check: results.link_health_check.score,
    },
  }));
  const usable = pages.filter((p) => p.usable).length;
  const usableCap = Math.round(FLOOR + (100 - FLOOR) * (total === 0 ? 0 : usable / total));
  const searchOpen = access.data.crawlers.some(
    (c) => c.purpose === 'search' && c.robots_allowed && c.http !== 'blocked',
  );
  const weighted = (Object.keys(components) as SnapshotComponent[]).reduce(
    (sum, key) => sum + (components[key] * SNAPSHOT_WEIGHTS[key]) / 100,
    0,
  );
  const score = Math.min(Math.round(weighted), usableCap, searchOpen ? 100 : FLOOR);

  // The same problem on several pages becomes one finding that lists the pages.
  const merged = new Map<string, Finding & { count: number; sum: number }>();
  const add = (component: SnapshotComponent, finding: Finding, page?: string) => {
    const key = `${component}:${finding.id}`;
    const share = SNAPSHOT_WEIGHTS[component] / 100;
    const known = merged.get(key);
    if (known) {
      known.count += 1;
      known.sum += finding.impact * share;
      if (page) known.pages?.push(page);
      if (SEVERITY_ORDER[finding.severity] < SEVERITY_ORDER[known.severity]) {
        known.severity = finding.severity;
      }
      return;
    }
    merged.set(key, {
      ...finding,
      check: `${component}.${finding.check}`,
      ...(page ? { pages: [page] } : {}),
      count: 1,
      sum: finding.impact * share,
    });
  };
  for (const finding of access.findings) add('aeo_crawler_access', finding);
  for (const { page, results } of perPage) {
    for (const [key, result] of Object.entries(results)) {
      for (const finding of result.findings) add(key as SnapshotComponent, finding, page.url);
    }
  }
  const findings = [...merged.values()].map(({ count, sum, ...finding }): Finding => {
    const siteWide = finding.pages === undefined;
    let impact = siteWide ? sum : sum / Math.max(1, perPage.length);
    if (PAGE_BLOCKERS.has(finding.id)) impact = Math.max(impact, (100 - FLOOR) * (count / total));
    if (siteWide && !searchOpen && finding.severity === 'critical') impact = 100 - FLOOR;
    const rounded = { ...finding, impact: round1(impact) };
    if (siteWide || count === 1) return rounded;
    // Titles and details can hold numbers from one page, so say which page they describe.
    return {
      ...rounded,
      title: `${GROUP_TITLES[finding.id] ?? finding.title} (${count} of ${perPage.length} pages)`,
      detail: `${finding.detail} (Example: ${finding.pages?.[0]})`,
    };
  });
  const own = (
    id: string,
    severity: Severity,
    impact: number,
    rest: Omit<Finding, 'id' | 'check' | 'severity' | 'impact'>,
  ) => findings.push({ id, check: 'seo_site_snapshot.discovery', severity, impact, ...rest });
  if (input.failed.length > 0) {
    own('pages_unreachable', 'high', round1((100 - FLOOR) * (input.failed.length / total)), {
      title: `${input.failed.length} of ${total} pages could not be fetched`,
      detail: 'The connection failed, timed out or was redirected somewhere this tool may not go.',
      fix: 'Make each page in the sitemap answer directly over HTTPS.',
      evidence: sample(input.failed.map((f) => `${f.url}: ${f.error}`)),
    });
  }
  if (!input.sitemap.found) {
    own('sitemap_not_found', 'info', 0, {
      title: 'No readable sitemap',
      detail: 'Pages were picked from links on the home page instead.',
      fix: 'Publish an XML sitemap and list it in robots.txt.',
    });
  }
  if (input.disallowed > 0) {
    own('pages_disallowed', 'info', 0, {
      title: `${input.disallowed} pages were skipped`,
      detail: 'robots.txt does not let UnisoulToolsBot read them.',
      fix: 'Allow UnisoulToolsBot in robots.txt to include them.',
    });
  }

  const grade = gradeFor(score);
  const ranked = rankFindings(findings);
  const top = ranked.filter((f) => f.impact > 0).slice(0, 3);
  const headline = `${site} scores ${score}/100 for AEO readiness`;
  return {
    score,
    findings: ranked,
    checks: (Object.keys(components) as SnapshotComponent[]).map((id) => ({
      id,
      title: COMPONENT_TITLES[id],
      weight: SNAPSHOT_WEIGHTS[id],
      earned: components[id] / 100,
      status: components[id] >= 90 ? 'pass' : components[id] >= 50 ? 'warn' : 'fail',
    })),
    data: {
      site,
      share: {
        headline,
        grade,
        score,
        text: `${headline} (grade ${grade}), based on ${perPage.length} page${perPage.length === 1 ? '' : 's'}.${
          top.length > 0 ? ` Fix first: ${top.map((f) => f.title).join('; ')}.` : ''
        } Checked with Unisoul.`,
      },
      components,
      pages,
      failed_pages: [...input.failed],
      sitemap: { ...input.sitemap },
      disallowed_pages: input.disallowed,
      crawler_access: access.data,
    },
  };
}

/** Titles for a finding on several pages, where the single-page title holds a count. */
const GROUP_TITLES: Readonly<Record<string, string>> = {
  http_status_error: 'Pages return an HTTP error',
  redirect_chain: 'Pages load through several redirects',
  h1_multiple: 'More than one H1 heading',
  image_alt_missing: 'Images have no alt attribute',
  json_ld_invalid: 'JSON-LD blocks are not valid JSON',
  thin_content: 'Too little main content',
  intro_too_long: 'The opening paragraph is too long',
  questions_without_direct_answer: 'Question headings lack a direct answer',
  broken_internal_links: 'Broken internal links',
  broken_outbound_links: 'Broken outbound links',
  link_redirect_chains: 'Links go through a redirect chain',
  internal_link_redirects: 'Internal links redirect',
  internal_links_nofollow: 'Internal links are nofollow',
  insecure_links: 'Links use http://',
  unverified_links: 'Links could not be verified',
  links_not_checked: 'Links were not checked',
};

const COMPONENT_TITLES: Readonly<Record<SnapshotComponent, string>> = {
  aeo_crawler_access: 'AI crawler access',
  aeo_content_readiness: 'Content readiness',
  structured_data_check: 'Structured data',
  seo_page_audit: 'On-page SEO',
  link_health_check: 'Link health',
};
