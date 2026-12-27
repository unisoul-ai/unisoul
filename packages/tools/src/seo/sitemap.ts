import { isHttpUrl } from './page.js';

export interface Sitemap {
  kind: 'urlset' | 'index' | 'invalid';
  urls: string[];
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
};

/** Reads `<loc>` values from a sitemap or sitemap index, or one URL per line from a text one. */
export function parseSitemap(text: string, maxUrls = 1000): Sitemap {
  const index = /<sitemapindex[\s>]/i.test(text);
  if (!index && !/<urlset[\s>]/i.test(text)) {
    const lines = text.split(/\s+/).filter(Boolean).slice(0, maxUrls);
    const plain = lines.length > 0 && lines.every(isHttpUrl);
    return { kind: plain ? 'urlset' : 'invalid', urls: plain ? lines : [] };
  }
  const urls: string[] = [];
  // Image and video extensions have their own <image:loc>, which are not pages.
  for (const m of text.matchAll(/<loc>\s*(?:<!\[CDATA\[([^\]<>]*)\]\]>|([^<]*))/gi)) {
    const raw = (m[1] ?? m[2] ?? '').trim();
    // Checked first because a failed URL parse throws, which is slow in bulk.
    if (!/^https?:/i.test(raw)) continue;
    const url = raw.replace(/&(amp|lt|gt|quot|apos);/g, (e) => ENTITIES[e] ?? e);
    if (isHttpUrl(url)) urls.push(url);
    if (urls.length >= maxUrls) break;
  }
  return { kind: index ? 'index' : 'urlset', urls };
}
