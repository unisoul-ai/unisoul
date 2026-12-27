import type { HeaderMap } from '../fetcher.js';
import { attr, elements, isHidden, parseHtml, textOf, type Element } from './html.js';

/** One fetched page. The analyzers take this and never touch the network. */
export interface PageContent {
  /** URL that answered, after redirects. */
  url: string;
  requestedUrl?: string;
  status: number;
  headers: HeaderMap;
  html: string;
  redirects?: readonly { url: string; status: number }[];
}

export interface PageLink {
  /** Absolute, without the fragment. */
  url: string;
  text: string;
  nofollow: boolean;
  internal: boolean;
}

export interface ParsedPage {
  content: PageContent;
  url: URL;
  isHtml: boolean;
  root: ReturnType<typeof parseHtml>;
  all: Element[];
}

export function header(headers: HeaderMap, name: string): string | undefined {
  return headers[name]?.join(', ');
}

export function isHtmlType(headers: HeaderMap): boolean {
  const type = header(headers, 'content-type');
  return type === undefined || /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(type);
}

export function parsePage(content: PageContent): ParsedPage {
  const isHtml = isHtmlType(content.headers);
  const root = parseHtml(isHtml ? content.html : '');
  return { content, url: new URL(content.url), isHtml, root, all: [...elements(root)] };
}

export function tags(page: ParsedPage, ...names: string[]): Element[] {
  return page.all.filter((e) => names.includes(e.tagName));
}

/** Content of every `<meta>` whose `name` or `property` matches, trimmed. */
export function metaValues(page: ParsedPage, name: string): string[] {
  return tags(page, 'meta')
    .filter((e) => [attr(e, 'name'), attr(e, 'property')].some((v) => v?.toLowerCase() === name))
    .map((e) => (attr(e, 'content') ?? '').trim());
}

export function relTokens(element: Element): string[] {
  return (attr(element, 'rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

/** The URL relative links resolve against: `<base href>` when it is valid. */
export function baseUrl(page: ParsedPage): URL {
  const href = tags(page, 'base')
    .map((e) => attr(e, 'href'))
    .find((v) => v !== undefined);
  return (href !== undefined && resolveUrl(href, page.url)) || page.url;
}

export function resolveUrl(href: string, base: URL): URL | null {
  try {
    return new URL(href.trim(), base);
  } catch {
    return null;
  }
}

export function isHttpUrl(value: string): boolean {
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** Same host, treating `www.` as the same site. */
export function sameSite(a: URL, b: URL): boolean {
  const bare = (u: URL) => u.hostname.replace(/^www\./, '');
  return bare(a) === bare(b);
}

/** Unique http(s) links in document order. A link is nofollow only when every copy is. */
export function pageLinks(page: ParsedPage): PageLink[] {
  const base = baseUrl(page);
  const byUrl = new Map<string, PageLink>();
  for (const element of tags(page, 'a', 'area')) {
    const href = attr(element, 'href');
    if (href === undefined || href.trim() === '' || href.trim().startsWith('#')) continue;
    const url = resolveUrl(href, base);
    if (!url || !['http:', 'https:'].includes(url.protocol)) continue;
    url.hash = '';
    const nofollow = relTokens(element).some((t) => ['nofollow', 'ugc', 'sponsored'].includes(t));
    const known = byUrl.get(url.href);
    if (known) known.nofollow &&= nofollow;
    else {
      const text = textOf(element, undefined, 200).slice(0, 120);
      byUrl.set(url.href, { url: url.href, text, nofollow, internal: sameSite(url, page.url) });
    }
  }
  return [...byUrl.values()];
}

const CHROME = new Set(['nav', 'aside', 'footer', 'form', 'dialog']);

function isChrome(element: Element): boolean {
  return (
    CHROME.has(element.tagName) ||
    ['navigation', 'banner', 'contentinfo', 'complementary'].includes(attr(element, 'role') ?? '')
  );
}

export interface ContentBlock {
  kind: 'heading' | 'paragraph' | 'list' | 'table';
  level?: number;
  text: string;
}

/** The main content area: `<main>`, a single `<article>`, or the body without page chrome. */
export function mainContent(page: ParsedPage): {
  source: 'main' | 'article' | 'body';
  text: string;
  blocks: ContentBlock[];
  elements: Element[];
} {
  const main = page.all.find((e) => e.tagName === 'main' || attr(e, 'role') === 'main');
  const articles = tags(page, 'article');
  const article = articles.length === 1 ? articles[0] : undefined;
  const root = main ?? article ?? tags(page, 'body')[0];
  const source = main ? 'main' : article ? 'article' : 'body';
  if (!root) return { source, text: '', blocks: [], elements: [] };
  // A site header is chrome, but a header inside the article usually holds its title.
  const skip = (e: Element) =>
    isChrome(e) || isHidden(e) || (source === 'body' && e.tagName === 'header');
  const inside = [...elements(root, skip)];
  const blocks: ContentBlock[] = [];
  let seen = 0;
  for (const element of inside) {
    const level = /^h([1-6])$/.exec(element.tagName)?.[1];
    const kind = level
      ? 'heading'
      : element.tagName === 'p'
        ? 'paragraph'
        : element.tagName === 'ul' || element.tagName === 'ol'
          ? 'list'
          : element.tagName === 'table'
            ? 'table'
            : null;
    if (!kind) continue;
    // Counts empty blocks too, so deeply nested empty markup stays cheap.
    seen += 1;
    if (seen > 2000) break;
    const text = textOf(element, skip, 500);
    if (text) blocks.push({ kind, text, ...(level ? { level: Number(level) } : {}) });
  }
  return { source, text: textOf(root, skip, Infinity), blocks, elements: inside };
}
