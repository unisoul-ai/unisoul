import {
  baseUrl,
  header,
  isHttpUrl,
  metaValues,
  parsePage,
  relTokens,
  resolveUrl,
  sameSite,
  tags,
  type PageContent,
  type ParsedPage,
} from './page.js';
import { attr, textOf } from './html.js';
import { sample, Scorecard, type Analysis, type Issue } from './scorecard.js';

export interface SeoPageData {
  title: string | null;
  meta_description: string | null;
  canonical: string | null;
  indexable: boolean;
  robots_directives: string[];
  headings: { level: number; text: string }[];
  images: { total: number; missing_alt: number };
  hreflang: { lang: string; url: string }[];
  open_graph: Record<string, string>;
  twitter: Record<string, string>;
}

/** Directives that take a value, so their colon does not name a crawler. */
const VALUED = new Set([
  'max-snippet',
  'max-image-preview',
  'max-video-preview',
  'unavailable_after',
]);

export interface RobotsDirective {
  source: 'meta' | 'header';
  /** `*`, or the crawler it is limited to, in lower case. */
  agent: string;
  directive: string;
}

/** Directives from `<meta name="robots">`, crawler-specific metas and `X-Robots-Tag`. */
export function robotsDirectives(page: ParsedPage): RobotsDirective[] {
  const found: RobotsDirective[] = [];
  const split = (value: string) =>
    value
      .toLowerCase()
      .split(',')
      .map((d) => d.trim())
      .filter(Boolean);
  for (const [name, agent] of [
    ['robots', '*'],
    ['googlebot', 'googlebot'],
    ['bingbot', 'bingbot'],
  ] as const) {
    for (const value of metaValues(page, name)) {
      for (const directive of split(value)) found.push({ source: 'meta', agent, directive });
    }
  }
  for (const value of page.content.headers['x-robots-tag'] ?? []) {
    let agent = '*';
    for (const part of split(value)) {
      const scoped = /^([\w-]+)\s*:\s*(.*)$/.exec(part);
      if (scoped?.[1] && !VALUED.has(scoped[1])) {
        agent = scoped[1];
        if (scoped[2]) found.push({ source: 'header', agent, directive: scoped[2] });
      } else {
        found.push({ source: 'header', agent, directive: part });
      }
    }
  }
  return found;
}

function lengthIssue(
  id: string,
  label: string,
  text: string,
  min: number,
  max: number,
): Issue | false {
  const length = [...text].length;
  if (length >= min && length <= max) return false;
  const short = length < min;
  return {
    id: `${id}_${short ? 'short' : 'long'}`,
    severity: 'low',
    loss: 0.4,
    title: `${label} is too ${short ? 'short' : 'long'}`,
    detail: `It has ${length} characters. ${short ? 'That gives little context.' : 'Search results usually cut it off.'}`,
    fix: `Aim for ${min} to ${max} characters${short ? ' and say what the page covers' : ', with the key words first'}.`,
    evidence: sample([text]),
  };
}

function checkCanonical(page: ParsedPage, card: Scorecard): string | null {
  const fromHtml = tags(page, 'link')
    .filter((e) => relTokens(e).includes('canonical'))
    .map((e) => attr(e, 'href')?.trim() ?? '');
  const fromHeader = [
    ...(header(page.content.headers, 'link') ?? '').matchAll(/<([^<>]*)>([^<>]*)/g),
  ]
    .filter((m) => /;\s*rel\s*=\s*"?canonical\b/i.test(m[2] ?? ''))
    .map((m) => m[1] ?? '');
  const values = [...new Set([...fromHtml, ...fromHeader])];
  const title = 'Canonical URL';
  const issues: Issue[] = [];
  const first = values[0];
  const resolved = first ? resolveUrl(first, baseUrl(page)) : null;
  if (first === undefined) {
    issues.push({
      id: 'canonical_missing',
      severity: 'medium',
      loss: 1,
      title: 'No canonical URL',
      detail: 'Search engines have to guess which copy of this page to index.',
      fix: `Give each page a <link rel="canonical"> with its own full URL, here ${page.url.origin}${page.url.pathname}.`,
    });
  } else if (values.length > 1) {
    issues.push({
      id: 'canonical_conflict',
      severity: 'high',
      loss: 1,
      title: 'Conflicting canonical URLs',
      detail: `The page declares ${values.length} different canonical URLs, so search engines may ignore all of them.`,
      fix: 'Keep one canonical URL across the HTML and the Link header.',
      evidence: sample(values),
    });
  } else if (!resolved || !isHttpUrl(resolved.href)) {
    issues.push({
      id: 'canonical_invalid',
      severity: 'high',
      loss: 1,
      title: 'Canonical URL is not valid',
      detail: 'The canonical link does not contain a usable web address.',
      fix: 'Set it to the full https:// URL of the preferred page.',
      evidence: sample([first]),
    });
  } else {
    const other = resolved.href.split('#')[0] !== page.url.href.split('#')[0];
    if (other && !sameSite(resolved, page.url)) {
      issues.push({
        id: 'canonical_other_site',
        severity: 'high',
        loss: 0.8,
        title: 'Canonical URL points to another site',
        detail: 'This tells search engines to index the other site instead of this page.',
        fix: 'Point the canonical URL at this page unless the other site is the original.',
        evidence: sample([resolved.href]),
      });
    } else if (other) {
      issues.push({
        id: 'canonical_other_page',
        severity: 'medium',
        loss: 0.4,
        title: 'Canonical URL points to a different page',
        detail: 'Search engines are asked to index another URL instead of the one audited.',
        fix: 'If this page should rank by itself, make its canonical URL match its own address.',
        evidence: sample([resolved.href]),
      });
    }
    if (!/^https?:\/\//i.test(first)) {
      issues.push({
        id: 'canonical_relative',
        severity: 'low',
        loss: 0.3,
        title: 'Canonical URL is relative',
        detail:
          'Relative canonical URLs break easily when a page is served from another path or host.',
        fix: `Use the full URL: ${resolved.href}`,
        evidence: sample([first]),
      });
    }
  }
  card.check('canonical', title, 10, issues);
  return resolved?.href ?? null;
}

const HREFLANG = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;

function checkHreflang(page: ParsedPage, card: Scorecard): SeoPageData['hreflang'] {
  const raw = tags(page, 'link')
    .filter((e) => relTokens(e).includes('alternate') && attr(e, 'hreflang') !== undefined)
    .map((e) => ({ lang: attr(e, 'hreflang')?.trim() ?? '', href: attr(e, 'href')?.trim() ?? '' }));
  if (raw.length === 0) {
    card.notApplicable('hreflang', 'Language alternates', 5);
    return [];
  }
  const list = raw.map(({ lang, href }) => ({
    lang,
    url: resolveUrl(href, baseUrl(page))?.href ?? href,
  }));
  const invalid = raw.filter((a) => !HREFLANG.test(a.lang) || /-uk$/i.test(a.lang));
  const relative = raw.filter((a) => !/^https?:\/\//i.test(a.href));
  const seen = new Set<string>();
  const duplicates = raw.filter((a) => {
    const key = a.lang.toLowerCase();
    return seen.has(key) || !seen.add(key);
  });
  const self = page.url.href.split('#')[0];
  card.check('hreflang', 'Language alternates', 5, [
    invalid.length > 0 && {
      id: 'hreflang_invalid_code',
      severity: 'medium',
      loss: 0.5,
      title: 'Invalid hreflang codes',
      detail: 'Search engines ignore alternates whose language or region code is not valid.',
      fix: 'Use an ISO 639-1 language with an optional ISO 3166-1 region, such as en-GB (not en-UK).',
      evidence: sample(invalid.map((a) => a.lang || '(empty)')),
    },
    !list.some((a) => a.url === self) && {
      id: 'hreflang_no_self_reference',
      severity: 'medium',
      loss: 0.4,
      title: 'Hreflang set does not include this page',
      detail: 'Each language version must list itself as well as the others.',
      fix: 'Add an hreflang entry for this page with its own URL.',
    },
    duplicates.length > 0 && {
      id: 'hreflang_duplicate',
      severity: 'medium',
      loss: 0.3,
      title: 'Duplicate hreflang entries',
      detail: 'The same language is listed more than once.',
      fix: 'Keep one URL per language and region.',
      evidence: sample(duplicates.map((a) => a.lang)),
    },
    relative.length > 0 && {
      id: 'hreflang_relative',
      severity: 'low',
      loss: 0.3,
      title: 'Hreflang URLs are not absolute',
      detail: 'Alternates must be full URLs, including https://.',
      fix: 'Write the full URL for every alternate.',
      evidence: sample(relative.map((a) => a.href || '(empty)')),
    },
    !seen.has('x-default') && {
      id: 'hreflang_no_default',
      severity: 'info',
      loss: 0,
      title: 'No x-default alternate',
      detail: 'Visitors whose language is not listed have no declared fallback page.',
      fix: 'Add an hreflang="x-default" entry for the fallback page.',
    },
  ]);
  return list;
}

function prefixedMeta(page: ParsedPage, prefix: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const element of tags(page, 'meta')) {
    const name = (attr(element, 'property') ?? attr(element, 'name') ?? '').toLowerCase().trim();
    const value = attr(element, 'content')?.trim();
    if (name.startsWith(prefix) && value && !Object.hasOwn(found, name)) found[name] = value;
  }
  return found;
}

/** On-page SEO: status, indexability, title, description, canonical, sharing tags and more. */
export function analyzeSeoPage(content: PageContent): Analysis<SeoPageData> {
  const page = parsePage(content);
  const card = new Scorecard();
  const ok = content.status >= 200 && content.status < 300;

  card.check('http_status', 'HTTP status', 15, [
    !ok && {
      id: 'http_status_error',
      severity: 'critical',
      loss: 1,
      cap: 20,
      title: `The page returns HTTP ${content.status}`,
      detail: [401, 403, 429, 503].includes(content.status)
        ? 'The site may be refusing automated requests. If crawlers get the same answer, they cannot index the page.'
        : 'Search engines only index pages that return a 200 status.',
      fix: 'Make the URL return 200, or redirect it to the page that replaced it.',
    },
    !page.isHtml && {
      id: 'not_html',
      severity: 'critical',
      loss: 1,
      cap: 20,
      title: 'The URL does not return HTML',
      detail: `The content type is ${header(content.headers, 'content-type') ?? 'missing'}, so there is no page to audit.`,
      fix: 'Audit an HTML page, or send the content type text/html.',
    },
  ]);

  const hops = content.redirects ?? [];
  const temporary = hops.filter((h) => h.status === 302 || h.status === 303 || h.status === 307);
  card.check('redirects', 'Redirects', 5, [
    hops.length > 1 && {
      id: 'redirect_chain',
      severity: 'medium',
      loss: hops.length > 2 ? 0.8 : 0.5,
      title: `${hops.length} redirects before the page loads`,
      detail: 'Each hop slows the page down and wastes crawl budget.',
      fix: `Redirect straight to ${content.url}, and link to that URL.`,
      evidence: sample(hops.map((h) => `${h.status} ${h.url}`)),
    },
    temporary.length > 0 && {
      id: 'redirect_temporary',
      severity: 'low',
      loss: 0.2,
      title: 'Temporary redirect in use',
      detail: 'A temporary redirect asks search engines to keep the old URL indexed.',
      fix: 'Use 301 or 308 if the move is permanent.',
      evidence: sample(temporary.map((h) => `${h.status} ${h.url}`)),
    },
  ]);

  const directives = robotsDirectives(page);
  const major = directives.filter((d) => ['*', 'googlebot', 'bingbot'].includes(d.agent));
  const noindex = major.filter((d) => ['noindex', 'none'].includes(d.directive));
  const nofollow = major.filter((d) => ['nofollow', 'none'].includes(d.directive));
  const nosnippet = major.filter((d) =>
    ['nosnippet', 'max-snippet:0'].includes(d.directive.replace(/\s/g, '')),
  );
  const show = (list: RobotsDirective[]) =>
    sample(
      list.map(
        (d) =>
          `${d.source === 'meta' ? 'meta robots' : 'X-Robots-Tag'}${d.agent === '*' ? '' : ` (${d.agent})`}: ${d.directive}`,
      ),
    );
  card.check('indexability', 'Indexability', 20, [
    noindex.length > 0 && {
      id: 'noindex',
      severity: 'critical',
      loss: 1,
      cap: 40,
      title: 'The page is set to noindex',
      detail: 'Search engines will leave this page out of their results.',
      fix: 'Remove the noindex directive if the page should be found in search.',
      evidence: show(noindex),
    },
    nosnippet.length > 0 && {
      id: 'nosnippet',
      severity: 'high',
      loss: 0.4,
      title: 'Snippets are turned off',
      detail: 'Search results and AI answers cannot quote this page.',
      fix: 'Remove nosnippet or max-snippet:0.',
      evidence: show(nosnippet),
    },
    nofollow.length > 0 && {
      id: 'page_nofollow',
      severity: 'medium',
      loss: 0.3,
      title: 'The page is set to nofollow',
      detail: 'Search engines will not follow any link on this page.',
      fix: 'Remove the page-level nofollow and mark single links instead.',
      evidence: show(nofollow),
    },
  ]);

  const titles = tags(page, 'title')
    .filter((e) => e.namespaceURI === 'http://www.w3.org/1999/xhtml')
    .map((e) => textOf(e));
  const title = titles.find(Boolean) ?? null;
  card.check('title', 'Title', 15, [
    title === null && {
      id: 'title_missing',
      severity: 'high',
      loss: 1,
      title: 'No page title',
      detail: 'The title is the headline in search results and a strong relevance signal.',
      fix: 'Add a unique <title> that names the topic of the page.',
    },
    titles.length > 1 && {
      id: 'title_multiple',
      severity: 'medium',
      loss: 0.4,
      title: 'More than one title element',
      detail: 'Search engines may pick the wrong one.',
      fix: 'Keep a single <title> in the head.',
      evidence: sample(titles),
    },
    title !== null && lengthIssue('title', 'Title', title, 15, 60),
  ]);

  const descriptions = metaValues(page, 'description');
  const description = descriptions.find(Boolean) ?? null;
  card.check('meta_description', 'Meta description', 10, [
    description === null && {
      id: 'meta_description_missing',
      severity: 'medium',
      loss: 1,
      title: 'No meta description',
      detail: 'Search engines will pick their own text for the result snippet.',
      fix: 'Add a meta description of 50 to 160 characters that answers what the page offers.',
    },
    descriptions.length > 1 && {
      id: 'meta_description_multiple',
      severity: 'low',
      loss: 0.4,
      title: 'More than one meta description',
      detail: 'Only one can be used, and it may not be the one you want.',
      fix: 'Keep a single meta description.',
    },
    description !== null &&
      lengthIssue('meta_description', 'Meta description', description, 50, 160),
  ]);

  const canonical = checkCanonical(page, card);

  const og = prefixedMeta(page, 'og:');
  const missingOg = ['og:title', 'og:description', 'og:image', 'og:url', 'og:type'].filter(
    (p) => !og[p],
  );
  const ogImage = og['og:image'];
  card.check('open_graph', 'Open Graph tags', 8, [
    missingOg.length > 0 && {
      id: 'open_graph_incomplete',
      severity: missingOg.length >= 3 ? 'medium' : 'low',
      loss: missingOg.length / 5,
      title: missingOg.length === 5 ? 'No Open Graph tags' : 'Open Graph tags are incomplete',
      detail: 'Shared links may show without a title, text or image.',
      fix: `Add ${missingOg.join(', ')}.`,
    },
    ogImage !== undefined &&
      !isHttpUrl(ogImage) && {
        id: 'open_graph_image_relative',
        severity: 'low',
        loss: 0.2,
        title: 'og:image is not a full URL',
        detail: 'Most sites that show link previews ignore relative image URLs.',
        fix: 'Use the full https:// URL of the image.',
        evidence: sample([ogImage]),
      },
  ]);

  const twitter = prefixedMeta(page, 'twitter:');
  const cardTypes = ['summary', 'summary_large_image', 'app', 'player'];
  const cardType = twitter['twitter:card'];
  const noFallback = ['title', 'image'].filter((p) => !twitter[`twitter:${p}`] && !og[`og:${p}`]);
  card.check('twitter_card', 'Twitter card', 4, [
    !cardTypes.includes(cardType ?? '') && {
      id: cardType ? 'twitter_card_invalid' : 'twitter_card_missing',
      severity: 'low',
      loss: 0.6,
      title: cardType ? 'Twitter card type is not valid' : 'No Twitter card type',
      detail: 'Links shared on X may show without a large preview.',
      fix: 'Add <meta name="twitter:card" content="summary_large_image">.',
    },
    noFallback.length > 0 && {
      id: 'twitter_card_incomplete',
      severity: 'low',
      loss: 0.4,
      title: 'The Twitter card has no title or image',
      detail: 'Neither Twitter tags nor Open Graph tags supply them.',
      fix: `Add ${noFallback.map((p) => `twitter:${p} or og:${p}`).join(', and ')}.`,
    },
  ]);

  const headings = tags(page, 'h1', 'h2', 'h3', 'h4', 'h5', 'h6')
    .slice(0, 500)
    .map((e) => ({ level: Number(e.tagName[1]), text: textOf(e, undefined, 200).slice(0, 200) }));
  const h1 = headings.filter((h) => h.level === 1);
  const empty = headings.filter((h) => h.text === '');
  const skips = headings.filter((h, i) => i > 0 && h.level > (headings[i - 1]?.level ?? 0) + 1);
  card.check('headings', 'Heading structure', 10, [
    h1.length === 0 && {
      id: 'h1_missing',
      severity: 'high',
      loss: 0.7,
      title: 'No H1 heading',
      detail: 'The H1 tells readers and crawlers what the page is about.',
      fix: 'Add one H1 that states the main topic.',
    },
    h1.length > 1 && {
      id: 'h1_multiple',
      severity: 'low',
      loss: 0.3,
      title: `${h1.length} H1 headings`,
      detail: 'Several H1s blur the main topic of the page.',
      fix: 'Keep one H1 and turn the others into H2s.',
      evidence: sample(h1.map((h) => h.text)),
    },
    skips.length > 0 && {
      id: 'heading_levels_skipped',
      severity: 'low',
      loss: 0.2,
      title: 'Heading levels are skipped',
      detail: 'The outline jumps over a level, for example from H2 to H4.',
      fix: 'Go down one heading level at a time.',
      evidence: sample(skips.map((h) => `H${h.level}: ${h.text}`)),
    },
    empty.length > 0 && {
      id: 'heading_empty',
      severity: 'low',
      loss: 0.2,
      title: 'Empty headings',
      detail: `${empty.length} heading elements have no text.`,
      fix: 'Remove them or give them text.',
    },
  ]);

  const images = tags(page, 'img');
  const noAlt = images.filter(
    (e) =>
      attr(e, 'alt') === undefined &&
      !['presentation', 'none'].includes(attr(e, 'role') ?? '') &&
      attr(e, 'aria-hidden') !== 'true',
  );
  if (images.length === 0) card.notApplicable('image_alt', 'Image alt text', 8);
  else {
    card.check('image_alt', 'Image alt text', 8, [
      noAlt.length > 0 && {
        id: 'image_alt_missing',
        severity: noAlt.length * 2 > images.length ? 'medium' : 'low',
        loss: noAlt.length / images.length,
        title: `${noAlt.length} of ${images.length} images have no alt attribute`,
        detail: 'Search engines and screen readers cannot tell what they show.',
        fix: 'Describe each image in its alt attribute. Use alt="" for decoration.',
        evidence: sample(noAlt.map((e) => attr(e, 'src') ?? '(no src)')),
      },
    ]);
  }

  const hreflang = checkHreflang(page, card);
  const lang = tags(page, 'html').map((e) => attr(e, 'lang')?.trim())[0];
  card.check('html_lang', 'Page language', 3, [
    !lang && {
      id: 'html_lang_missing',
      severity: 'low',
      loss: 1,
      title: 'The page does not declare its language',
      detail: 'Browsers, screen readers and crawlers have to guess it.',
      fix: 'Add a lang attribute, for example <html lang="en">.',
    },
  ]);

  return card.finish({
    title,
    meta_description: description,
    canonical,
    indexable: ok && noindex.length === 0,
    robots_directives: directives.map((d) => (d.agent === '*' ? '' : `${d.agent}: `) + d.directive),
    headings: headings.slice(0, 100),
    images: { total: images.length, missing_alt: noAlt.length },
    hreflang,
    open_graph: og,
    twitter,
  });
}
