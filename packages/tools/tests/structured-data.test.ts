import { describe, expect, it } from 'vitest';
import { analyzeStructuredData } from '../src/seo/index.js';
import { BAD_PAGE, GOOD_PAGE, ids, page } from './helpers.js';

const CONTEXT = 'https://schema.org';
const script = (value: unknown) =>
  `<script type="application/ld+json">${typeof value === 'string' ? value : JSON.stringify(value)}</script>`;
const check = (...blocks: unknown[]) => analyzeStructuredData(page(blocks.map(script).join('')));
/** Problems reported for a single node. */
const problems = (node: Record<string, unknown>) =>
  check({ '@context': CONTEXT, ...node }).data.entities[0]?.problems;

describe('analyzeStructuredData', () => {
  it('gives complete JSON-LD full marks', () => {
    const result = analyzeStructuredData(page(GOOD_PAGE));
    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.data.types).toEqual({ Organization: 1, BlogPosting: 1, Person: 1 });
    expect(result.data.same_as).toHaveLength(2);
  });

  it('scores a page whose only block is broken', () => {
    const result = analyzeStructuredData(page(BAD_PAGE));
    expect({
      score: result.score,
      findings: result.findings.map((f) => [f.id, f.severity, f.impact]),
    }).toMatchSnapshot();
    expect(ids(result)).toContain('json_ld_invalid');
  });

  it('scores a page without any structured data as zero', () => {
    const result = analyzeStructuredData(page('<h1>Hi</h1>'));
    expect(result.score).toBe(0);
    expect(result.findings[0]?.id).toBe('no_structured_data');
  });

  it('notes microdata', () => {
    const result = analyzeStructuredData(
      page('<div itemscope itemtype="https://schema.org/Product"><b itemprop="name">K</b></div>'),
    );
    expect(result.data.microdata_types).toEqual(['Product']);
    expect(ids(result)).toContain('only_microdata');
  });

  it('reads arrays, @graph, nested items, several types and prefixed types', () => {
    const result = check(
      [{ '@context': CONTEXT, '@type': 'WebSite', name: 'A', url: 'https://a.example' }],
      {
        '@context': { '@vocab': 'http://schema.org/' },
        '@graph': [{ '@type': ['Organization', 'https://schema.org/Brand'], name: 'B' }],
      },
      { '@context': CONTEXT, '@type': 'WebPage', author: { '@type': 'schema:Person', name: 'C' } },
    );
    expect(result.data.types).toEqual({
      WebSite: 1,
      Organization: 1,
      Brand: 1,
      WebPage: 1,
      Person: 1,
    });
    expect(ids(result)).not.toContain('context_missing');
  });

  it('keeps going after a broken block, and reads types with a charset', () => {
    const result = analyzeStructuredData(
      page(
        `${script('{oops')}<script type="application/ld+json; charset=utf-8">{"@context":"https://schema.org","@type":"Person","name":"R"}</script>`,
      ),
    );
    expect(result.data).toMatchObject({
      json_ld_blocks: 2,
      invalid_blocks: 1,
      types: { Person: 1 },
    });
    expect(result.findings.find((f) => f.id === 'json_ld_invalid')?.evidence).toEqual([
      'block 1: {oops',
    ]);
  });

  it('flags a missing context', () => {
    expect(ids(check({ '@type': 'Person', name: 'R' }))).toContain('context_missing');
  });

  it.each([
    ['Organization', { name: 'A' }, ['url is missing']],
    ['LocalBusiness', { name: 'A', url: '/home' }, ['url is not a full URL']],
    ['WebSite', { url: 'https://a.example' }, ['name is missing']],
    [
      'Person',
      { name: 'R', sameAs: ['https://ok.example', '@robin'] },
      ['sameAs has a value that is not a full URL'],
    ],
    ['Article', { headline: 'H' }, ['author is missing', 'datePublished is missing']],
    [
      'NewsArticle',
      { headline: 'H', author: { '@type': 'Person' }, datePublished: '2026-02-30' },
      ['datePublished is not an ISO 8601 date', 'author has no name'],
    ],
    [
      'TechArticle',
      { headline: 'H', author: 'Robin', datePublished: '2026-02-03T10:00+02:00' },
      [],
    ],
    ['FAQPage', {}, ['mainEntity is missing']],
    [
      'FAQPage',
      { mainEntity: [{ '@type': 'Question', name: 'Why?' }] },
      ['a question has no name or no acceptedAnswer.text'],
    ],
    [
      'FAQPage',
      {
        mainEntity: {
          '@type': 'Question',
          name: 'Why?',
          acceptedAnswer: { '@type': 'Answer', text: 'Because.' },
        },
      },
      [],
    ],
    ['Product', { name: 'K' }, ['offers, review or aggregateRating is missing']],
    [
      'Product',
      { name: 'K', offers: { '@type': 'Offer', price: 10 } },
      ['an offer has no price or priceCurrency'],
    ],
    ['Product', { name: 'K', offers: { price: 0, priceCurrency: 'EUR' } }, []],
    [
      'Product',
      { name: 'K', offers: { lowPrice: '5', priceCurrency: 'EUR', '@type': 'AggregateOffer' } },
      [],
    ],
    [
      'BreadcrumbList',
      { itemListElement: [{ position: 1, name: 'Home' }, { name: 'Guide' }] },
      ['item 1 has no item URL', 'item 2 has no position'],
    ],
    [
      'BreadcrumbList',
      {
        itemListElement: [
          { position: 1, item: { '@id': 'https://a.example/', name: 'Home' } },
          { position: 2, name: 'Guide' },
        ],
      },
      [],
    ],
  ])('validates %s %j', (type, node, expected) => {
    expect(problems({ '@type': type, ...node })).toEqual(expected);
  });

  it('follows @id references, across blocks', () => {
    const result = check(
      {
        '@context': CONTEXT,
        '@type': 'Article',
        headline: 'H',
        datePublished: '2026-01-01',
        author: { '@id': '#robin' },
      },
      { '@context': CONTEXT, '@type': 'Person', '@id': '#robin', name: 'Robin' },
    );
    expect(result.data.entities[0]?.problems).toEqual([]);
  });

  it('does not let names from the prototype pass as types', () => {
    const result = check({ '@context': CONTEXT, '@type': 'constructor' });
    expect(result.data.types).toEqual({ constructor: 1 });
    expect(result.data.entities).toEqual([]);
  });

  it('survives deeply nested data', () => {
    const deep = `${'{"@type":"Thing","a":'.repeat(3000)}1${'}'.repeat(3000)}`;
    expect(check(deep).data.types).toEqual({ Thing: 3000 });
  });
});
