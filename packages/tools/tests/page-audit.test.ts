import { describe, expect, it } from 'vitest';
import { analyzeSeoPage } from '../src/seo/index.js';
import { BAD_PAGE, GOOD_PAGE, ids, page } from './helpers.js';

const head = (extra: string) =>
  analyzeSeoPage(page(`<html lang="en"><head>${extra}</head><body><h1>Hi</h1></body></html>`));

describe('analyzeSeoPage', () => {
  it('gives a complete page full marks', () => {
    const result = analyzeSeoPage(page(GOOD_PAGE));
    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.data).toMatchObject({
      title: 'How to descale a kettle in 15 minutes',
      canonical: 'https://acme.example/guide',
      indexable: true,
      images: { total: 2, missing_alt: 0 },
    });
  });

  it('ranks the problems of a bad page by impact', () => {
    const result = analyzeSeoPage(page(BAD_PAGE));
    expect({
      score: result.score,
      findings: result.findings.map((f) => [f.id, f.severity, f.impact]),
    }).toMatchSnapshot();
    expect(result.findings[0]?.id).toBe('noindex');
    expect(result.data.indexable).toBe(false);
    const impacts = result.findings.map((f) => f.impact);
    expect(impacts).toEqual([...impacts].sort((a, b) => b - a));
    expect(result.findings.every((f) => f.fix.length > 10)).toBe(true);
  });

  it('is deterministic', () => {
    expect(analyzeSeoPage(page(BAD_PAGE))).toEqual(analyzeSeoPage(page(BAD_PAGE)));
  });

  it('caps pages that return an error', () => {
    const result = analyzeSeoPage(page(GOOD_PAGE, { status: 404 }));
    expect(result.score).toBe(20);
    expect(result.findings[0]).toMatchObject({ id: 'http_status_error', severity: 'critical' });
  });

  it('caps responses that are not HTML', () => {
    const result = analyzeSeoPage(
      page('%PDF', { headers: { 'content-type': ['application/pdf'] } }),
    );
    expect(result.score).toBeLessThanOrEqual(20);
    expect(result.findings[0]?.id).toBe('not_html');
  });

  it('survives an empty document', () => {
    expect(analyzeSeoPage(page('')).data.title).toBeNull();
  });

  it.each([
    [['noindex'], true],
    [['max-snippet:20, noindex'], true],
    [['none'], true],
    [['googlebot: noindex, nofollow'], true],
    [['otherbot: noindex'], false],
    [['otherbot: noindex', 'nofollow'], false],
    [['max-image-preview: large, index'], false],
    [['unavailable_after: 25 Jun 2030 15:00:00 PST'], false],
  ])('reads X-Robots-Tag %j', (values, blocked) => {
    const result = analyzeSeoPage(
      page(GOOD_PAGE, { headers: { 'content-type': ['text/html'], 'x-robots-tag': values } }),
    );
    expect(ids(result).includes('noindex')).toBe(blocked);
  });

  it('flags nosnippet, because answers cannot quote the page', () => {
    expect(ids(head('<meta name="robots" content="max-snippet: 0">'))).toContain('nosnippet');
  });

  it('reports redirect chains and temporary redirects', () => {
    const hop = (status: number) => ({ url: 'https://acme.example/old', status });
    expect(ids(analyzeSeoPage(page(GOOD_PAGE, { redirects: [hop(301)] })))).toEqual([]);
    expect(ids(analyzeSeoPage(page(GOOD_PAGE, { redirects: [hop(301), hop(302)] })))).toEqual([
      'redirect_chain',
      'redirect_temporary',
    ]);
  });

  it.each([
    ['<link rel="canonical" href="/guide">', 'canonical_relative'],
    ['<link rel="canonical" href="https://acme.example/other">', 'canonical_other_page'],
    ['<link rel="canonical" href="https://other.example/">', 'canonical_other_site'],
    ['<link rel="canonical" href="mailto:a@b.c">', 'canonical_invalid'],
    ['<link rel="canonical" href="">', 'canonical_invalid'],
    [
      '<link rel="canonical" href="https://acme.example/a"><link rel="canonical" href="https://acme.example/b">',
      'canonical_conflict',
    ],
    ['', 'canonical_missing'],
  ])('checks canonical %s', (html, id) => {
    expect(ids(head(html)).filter((i) => i.startsWith('canonical'))).toEqual([id]);
  });

  it('accepts a canonical sent in the Link header', () => {
    const result = analyzeSeoPage(
      page('<h1>Hi</h1>', {
        headers: {
          link: ['</style.css>; rel=preload', '<https://acme.example/guide>; rel="canonical"'],
        },
      }),
    );
    expect(result.data.canonical).toBe('https://acme.example/guide');
  });

  it('checks hreflang codes, self reference, duplicates and URLs', () => {
    const result = head(
      '<link rel="alternate" hreflang="en-UK" href="/uk"><link rel="alternate" hreflang="de" href="https://acme.example/de"><link rel="alternate" hreflang="de" href="https://acme.example/at">',
    );
    expect(
      ids(result)
        .filter((i) => i.startsWith('hreflang'))
        .sort(),
    ).toEqual([
      'hreflang_duplicate',
      'hreflang_invalid_code',
      'hreflang_no_default',
      'hreflang_no_self_reference',
      'hreflang_relative',
    ]);
    expect(head('').checks.find((c) => c.id === 'hreflang')?.status).toBe('not_applicable');
  });

  it('ignores SVG titles, and counts characters rather than code units', () => {
    const result = analyzeSeoPage(
      page(`<title>${'🫖'.repeat(20)}</title><body><svg><title>Icon</title></svg></body>`),
    );
    expect(ids(result).filter((i) => i.startsWith('title'))).toEqual([]);
  });

  it('treats empty alt text and hidden images as decorative', () => {
    const result = analyzeSeoPage(
      page('<img src=a alt=""><img src=b role="presentation"><img src=c aria-hidden="true">'),
    );
    expect(result.data.images).toEqual({ total: 3, missing_alt: 0 });
  });
});
