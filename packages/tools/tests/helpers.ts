import {
  FetchError,
  type Fetcher,
  type FetchErrorCode,
  type FetchRequest,
  type HeaderMap,
} from '../src/fetcher.js';
import type { PageContent } from '../src/seo/index.js';

export interface FixtureResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  /** Answer as if this URL redirected here. */
  finalUrl?: string;
  redirects?: { url: string; status: number }[];
  error?: FetchErrorCode;
}

type Route = FixtureResponse | string | ((request: FetchRequest) => FixtureResponse);

const toHeaders = (headers: Record<string, string>): HeaderMap =>
  Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), [v]]));

/** Serves canned responses by exact URL. Unknown URLs get a 404. Never touches the network. */
export function fixtureFetcher(routes: Record<string, Route>) {
  const requests: FetchRequest[] = [];
  const fetcher: Fetcher = {
    async fetch(request) {
      requests.push(request);
      const route = routes[request.url];
      const r: FixtureResponse =
        route === undefined
          ? { status: 404, body: 'Not found' }
          : typeof route === 'string'
            ? { body: route }
            : typeof route === 'function'
              ? route(request)
              : route;
      if (r.error) throw new FetchError(r.error, 'fixture error', request.url, r.redirects);
      const body = r.body ?? '';
      return {
        url: request.url,
        finalUrl: r.finalUrl ?? request.url,
        status: r.status ?? 200,
        headers: toHeaders({ 'content-type': 'text/html; charset=utf-8', ...r.headers }),
        body,
        bytes: Buffer.byteLength(body),
        truncated: false,
        redirects: r.redirects ?? [],
      };
    },
  };
  return { fetcher, requests };
}

export function page(html: string, overrides: Partial<PageContent> = {}): PageContent {
  return {
    url: 'https://acme.example/guide',
    status: 200,
    headers: { 'content-type': ['text/html'] },
    html,
    ...overrides,
  };
}

export const ids = (result: { findings: { id: string }[] }) => result.findings.map((f) => f.id);

const words = (n: number) =>
  Array.from({ length: n }, (_, i) => ['kettle', 'water', 'boils', 'quickly', 'today'][i % 5]).join(
    ' ',
  );

export const GOOD_JSON_LD = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': 'https://acme.example/#org',
      name: 'Acme Kettles',
      url: 'https://acme.example/',
      logo: 'https://acme.example/logo.png',
      description: 'We make kettles.',
      sameAs: ['https://github.com/acme', 'https://www.linkedin.com/company/acme'],
    },
    {
      '@type': 'BlogPosting',
      headline: 'How to descale a kettle',
      author: { '@type': 'Person', name: 'Robin Vale' },
      publisher: { '@id': 'https://acme.example/#org' },
      image: 'https://acme.example/kettle.jpg',
      datePublished: '2026-01-10',
      dateModified: '2026-02-01T09:00:00Z',
    },
  ],
};

export const GOOD_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<title>How to descale a kettle in 15 minutes</title>
<meta name="description" content="Descale a kettle with vinegar or citric acid in 15 minutes. Steps, amounts and how often to do it.">
<link rel="canonical" href="https://acme.example/guide">
<meta property="og:title" content="How to descale a kettle">
<meta property="og:description" content="Steps and amounts.">
<meta property="og:image" content="https://acme.example/kettle.jpg">
<meta property="og:url" content="https://acme.example/guide">
<meta property="og:type" content="article">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" hreflang="en" href="https://acme.example/guide">
<link rel="alternate" hreflang="de" href="https://acme.example/de/guide">
<link rel="alternate" hreflang="x-default" href="https://acme.example/guide">
<script type="application/ld+json">${JSON.stringify(GOOD_JSON_LD)}</script>
</head><body>
<nav><a href="/">Home</a><a href="/shop">Shop</a></nav>
<main>
<h1>How to descale a kettle</h1>
<p class="byline">By Robin Vale, <time datetime="2026-02-01">1 February 2026</time></p>
<p>To descale a kettle, fill it halfway with equal parts white vinegar and water, boil it, wait fifteen minutes, then rinse it twice with fresh water before you use it again.</p>
<h2>How often should you descale a kettle?</h2>
<p>Once a month in a hard water area, and every three months elsewhere.</p>
<h2>What do you need?</h2>
<ul><li>White vinegar</li><li>Water</li></ul>
<h2>The science of limescale</h2>
<p>${words(300)}</p>
<img src="/kettle.jpg" alt="A clean kettle"><img src="/line.svg" alt="">
<p><a href="https://source.example/study">Study</a></p>
</main></body></html>`;

export const BAD_PAGE = `<html><head>
<meta name="robots" content="noindex, nofollow">
<link rel="canonical" href="https://other.example/">
<link rel="alternate" hreflang="en-UK" href="/uk">
<script type="application/ld+json">{"@type": "Organization", "name": "Acme",}</script>
</head><body>
<h2>Welcome</h2><h4>Deals</h4><h2></h2>
<img src="a.png"><img src="b.png">
<p>Buy now.</p>
</body></html>`;

/** What a client-rendered app sends before its scripts run. */
export const SPA_PAGE = `<!doctype html><html lang="en"><head><title>Acme dashboard app</title>
<script type="module" src="/app.js"></script></head>
<body><div id="root"></div><noscript>You need to enable JavaScript.</noscript></body></html>`;
