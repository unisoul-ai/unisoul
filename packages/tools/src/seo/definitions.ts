import type { JsonSchema, ToolDefinition } from '../types.js';

/** Version of the six tools. Raise it when a change can move a score or alter the output. */
export const TOOL_VERSION = '1.0.0';

export type SeoToolId =
  | 'seo_page_audit'
  | 'aeo_crawler_access'
  | 'structured_data_check'
  | 'aeo_content_readiness'
  | 'link_health_check'
  | 'seo_site_snapshot';

const string: JsonSchema = { type: 'string' };
const nullableString: JsonSchema = { type: ['string', 'null'] };
const boolean: JsonSchema = { type: 'boolean' };
const count: JsonSchema = { type: 'integer', minimum: 0 };
const score: JsonSchema = { type: 'integer', minimum: 0, maximum: 100 };
const nullableInteger: JsonSchema = { type: ['integer', 'null'] };
const strings: JsonSchema = { type: 'array', items: string };

/** An object with exactly these fields. */
function object(properties: Record<string, JsonSchema>, description?: string): JsonSchema {
  return {
    type: 'object',
    ...(description ? { description } : {}),
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}
const array = (items: JsonSchema): JsonSchema => ({ type: 'array', items });
const map = (values: JsonSchema): JsonSchema => ({ type: 'object', additionalProperties: values });

function input(extra: Record<string, JsonSchema> = {}, urlText?: string): JsonSchema {
  return {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: urlText ?? 'Public https:// page to audit. The scheme may be left out.',
        minLength: 1,
        maxLength: 2048,
      },
      ...extra,
    },
    required: ['url'],
    additionalProperties: false,
  };
}

const finding: JsonSchema = {
  type: 'object',
  properties: {
    id: string,
    check: string,
    severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
    impact: { type: 'number', minimum: 0, maximum: 100, description: 'Score points it costs.' },
    title: string,
    detail: string,
    fix: { type: 'string', description: 'What to change.' },
    evidence: strings,
    pages: strings,
  },
  required: ['id', 'check', 'severity', 'impact', 'title', 'detail', 'fix'],
  additionalProperties: false,
};

function output(data: JsonSchema): JsonSchema {
  return object({
    tool_id: string,
    tool_version: string,
    target: { type: 'string', description: 'The URL audited, after redirects.' },
    score,
    summary: string,
    findings: { ...array(finding), description: 'Ranked by impact, highest first.' },
    checks: array(
      object({
        id: string,
        title: string,
        status: { type: 'string', enum: ['pass', 'warn', 'fail', 'not_applicable'] },
        weight: { type: 'number', minimum: 0 },
        earned: { type: 'number', minimum: 0, maximum: 1 },
      }),
    ),
    data,
    fetches: array(
      object({
        url: string,
        final_url: nullableString,
        status: nullableInteger,
        redirects: array(object({ url: string, status: { type: 'integer' } })),
        content_type: nullableString,
        bytes: count,
        truncated: boolean,
        user_agent: string,
        error: nullableString,
      }),
    ),
  });
}

const crawlerAccessData = object({
  robots: object({
    status: nullableInteger,
    state: { type: 'string', enum: ['found', 'missing', 'unavailable'] },
    groups: count,
  }),
  crawlers: array(
    object({
      name: string,
      operator: string,
      purpose: { type: 'string', enum: ['search', 'training'] },
      robots_allowed: boolean,
      robots_group: { type: 'string', enum: ['specific', 'wildcard', 'none'] },
      robots_rule: nullableString,
      http: { type: 'string', enum: ['ok', 'blocked', 'inconclusive', 'not_tested'] },
      http_status: nullableInteger,
    }),
  ),
  sitemaps: strings,
  llms_txt: object({ found: boolean, valid: boolean, title: nullableString, links: count }),
});

const sitemapInfo = object({ found: boolean, urls: count });
const pageScores = {
  aeo_content_readiness: score,
  structured_data_check: score,
  seo_page_audit: score,
  link_health_check: score,
};

const common = { category: 'seo', version: TOOL_VERSION, local: true } as const;

export const SEO_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    ...common,
    id: 'seo_page_audit',
    name: 'SEO page audit',
    summary: 'Checks one page for on-page SEO problems and says how to fix each one.',
    description:
      'Audits the title, meta description, canonical URL, Open Graph and Twitter tags, headings, image alt text, hreflang, indexability (meta robots and X-Robots-Tag), HTTP status and redirects of one page.',
    tags: ['seo', 'on-page', 'audit', 'metadata', 'indexability', 'canonical', 'hreflang'],
    input_schema: input(),
    output_schema: output(
      object({
        title: nullableString,
        meta_description: nullableString,
        canonical: nullableString,
        indexable: boolean,
        robots_directives: strings,
        headings: array(
          object({ level: { type: 'integer', minimum: 1, maximum: 6 }, text: string }),
        ),
        images: object({ total: count, missing_alt: count }),
        hreflang: array(object({ lang: string, url: string })),
        open_graph: map(string),
        twitter: map(string),
      }),
    ),
    pricing: { kind: 'free', limits: { pages_per_run: 1 } },
    example: {
      description: 'Audit a pricing page.',
      input: { url: 'https://www.example.com/pricing' },
    },
  },
  {
    ...common,
    id: 'aeo_crawler_access',
    name: 'AI crawler access check',
    summary: 'Shows which AI crawlers can read a page, and what stops the others.',
    description:
      'Reads robots.txt for GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-SearchBot, PerplexityBot, Google-Extended, Bingbot and CCBot, validates llms.txt, looks for sitemap lines, and compares responses to crawler and browser user agents to spot CDN or firewall blocks.',
    tags: ['aeo', 'geo', 'ai-crawlers', 'robots-txt', 'llms-txt', 'sitemap', 'cdn', 'firewall'],
    input_schema: input(),
    output_schema: output(crawlerAccessData),
    pricing: { kind: 'free', limits: { pages_per_run: 1 } },
    example: {
      description: 'See whether AI search engines can read a home page.',
      input: { url: 'https://www.example.com/' },
    },
  },
  {
    ...common,
    id: 'structured_data_check',
    name: 'Structured data check',
    summary: 'Validates the JSON-LD on a page and lists missing schema.org properties.',
    description:
      'Extracts JSON-LD (arrays, @graph and nested items), reports parse errors, notes microdata, and validates Organization, WebSite, Article, FAQPage, Product, BreadcrumbList and Person, including sameAs.',
    tags: ['seo', 'aeo', 'structured-data', 'schema-org', 'json-ld', 'rich-results'],
    input_schema: input(),
    output_schema: output(
      object({
        json_ld_blocks: count,
        invalid_blocks: count,
        types: map(count),
        entities: array(
          object({
            type: string,
            name: nullableString,
            problems: strings,
            missing_recommended: strings,
          }),
        ),
        same_as: strings,
        microdata_types: strings,
      }),
    ),
    pricing: { kind: 'free', limits: { pages_per_run: 1 } },
    example: {
      description: 'Validate the JSON-LD of an article.',
      input: { url: 'https://www.example.com/blog/launch' },
    },
  },
  {
    ...common,
    id: 'aeo_content_readiness',
    name: 'Content readiness check',
    summary: 'Scores how easily an answer engine can quote and attribute a page.',
    description:
      'Looks for an answer-first introduction, question headings with direct answers, lists and tables, dates, an author and enough words, and checks that the main content is readable without JavaScript.',
    tags: ['aeo', 'geo', 'content', 'answers', 'readability', 'javascript', 'author'],
    input_schema: input(),
    output_schema: output(
      object({
        word_count: count,
        content_source: { type: 'string', enum: ['main', 'article', 'body'] },
        needs_javascript: boolean,
        intro: { ...object({ text: string, words: count }), type: ['object', 'null'] },
        headings: count,
        question_headings: array(object({ text: string, answered: boolean })),
        lists: count,
        tables: count,
        author: nullableString,
        dates: strings,
      }),
    ),
    pricing: { kind: 'free', limits: { pages_per_run: 1 } },
    example: {
      description: 'Check whether a guide is easy to quote.',
      input: { url: 'https://www.example.com/guides/getting-started' },
    },
  },
  {
    ...common,
    id: 'link_health_check',
    name: 'Link health check',
    summary: 'Finds broken links, redirect chains and nofollow links on a page.',
    description:
      'Requests up to 50 links on one page, internal ones first, and reports broken internal and outbound links, redirect chains, internal nofollow links and links that still use http://.',
    tags: ['seo', 'links', 'broken-links', 'redirects', 'nofollow'],
    input_schema: input({
      max_links: {
        type: 'integer',
        description: 'Most links to request.',
        minimum: 1,
        maximum: 50,
        default: 50,
      },
    }),
    output_schema: output(
      object({
        links_found: count,
        links_checked: count,
        links: array(
          object({
            url: string,
            text: string,
            internal: boolean,
            nofollow: boolean,
            state: {
              type: 'string',
              enum: ['ok', 'redirect', 'broken', 'unverified', 'not_https', 'not_checked'],
            },
            status: nullableInteger,
            error: nullableString,
            redirects: count,
            final_url: nullableString,
          }),
        ),
      }),
    ),
    pricing: { kind: 'free', limits: { pages_per_run: 1, links_per_run: 50 } },
    example: {
      description: 'Check the first 20 links on a resources page.',
      input: { url: 'https://www.example.com/resources', max_links: 20 },
    },
  },
  {
    ...common,
    id: 'seo_site_snapshot',
    name: 'Site snapshot',
    summary: 'Audits up to 10 pages of a site and returns one AEO readiness score.',
    description:
      'Finds pages through the sitemap, runs the page audit, structured data, content and link checks on up to 10 of them, checks AI crawler access once, and returns one prioritized report with a score you can share.',
    tags: ['seo', 'aeo', 'geo', 'site-audit', 'report', 'sitemap', 'score'],
    input_schema: input(
      {
        max_pages: {
          type: 'integer',
          description: 'Most pages to audit, home page included.',
          minimum: 1,
          maximum: 10,
          default: 10,
        },
      },
      'Any https:// page of the site. The audit starts at its home page.',
    ),
    output_schema: output(
      object({
        site: string,
        share: object({
          headline: string,
          grade: { type: 'string', enum: ['A', 'B', 'C', 'D', 'F'] },
          score,
          text: string,
        }),
        components: object({ aeo_crawler_access: score, ...pageScores }),
        pages: array(
          object({
            url: string,
            status: { type: 'integer' },
            usable: boolean,
            scores: object(pageScores),
          }),
        ),
        failed_pages: array(object({ url: string, error: string })),
        sitemap: sitemapInfo,
        disallowed_pages: count,
        crawler_access: crawlerAccessData,
      }),
    ),
    pricing: { kind: 'free', limits: { pages_per_run: 10, links_per_run: 50 } },
    example: {
      description: 'Score a whole site.',
      input: { url: 'https://www.example.com', max_pages: 10 },
    },
  },
];
