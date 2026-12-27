import { describe, expect, it } from 'vitest';
import { analyzeContentReadiness } from '../src/seo/index.js';
import { countWords } from '../src/seo/html.js';
import { BAD_PAGE, GOOD_PAGE, ids, page, SPA_PAGE } from './helpers.js';

const analyze = (html: string) => analyzeContentReadiness(page(html));
const words = (n: number) => 'word '.repeat(n).trim();

describe('analyzeContentReadiness', () => {
  it('gives a well structured article full marks', () => {
    const result = analyze(GOOD_PAGE);
    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.data).toMatchObject({
      content_source: 'main',
      needs_javascript: false,
      author: 'Robin Vale',
      lists: 1,
      question_headings: [
        { text: 'How often should you descale a kettle?', answered: true },
        { text: 'What do you need?', answered: true },
      ],
    });
  });

  it('scores a thin page', () => {
    const result = analyze(BAD_PAGE);
    expect({
      score: result.score,
      findings: result.findings.map((f) => [f.id, f.severity, f.impact]),
    }).toMatchSnapshot();
  });

  it('caps a page that needs JavaScript', () => {
    const result = analyze(SPA_PAGE);
    expect(result.score).toBeLessThanOrEqual(25);
    expect(result.findings[0]).toMatchObject({ id: 'needs_javascript', severity: 'critical' });
  });

  it('does not blame JavaScript when the server sends the content', () => {
    const html = `<script src=a.js></script><div id="root"><main><h1>T</h1><p>${words(80)}</p></main></div>`;
    expect(analyze(html).data.needs_javascript).toBe(false);
  });

  it('does not blame JavaScript for a short static page', () => {
    expect(ids(analyze('<h1>Hello</h1><p>Back soon.</p>'))).not.toContain('needs_javascript');
  });

  it('leaves out navigation, footers and hidden text', () => {
    const result = analyze(
      `<header>${words(9)}</header><nav>${words(9)}</nav><p>one two three</p><p hidden>${words(9)}</p><div style="display: none">${words(9)}</div><footer>${words(9)}</footer><script>var a = 1</script>`,
    );
    expect(result.data).toMatchObject({ word_count: 3, content_source: 'body' });
  });

  it.each([
    [`<main><h1>T</h1><h2>Part</h2><p>${words(40)}</p></main>`, 'no_answer_first'],
    [`<main><h1>T</h1><p>${words(120)}</p></main>`, 'intro_too_long'],
    [`<main><h1>T</h1><p>${words(10)}</p></main>`, 'intro_too_short'],
  ])('checks the introduction', (html, id) => {
    expect(ids(analyze(html))).toContain(id);
  });

  it('accepts an introduction when the H1 sits outside main', () => {
    const html = `<header><h1>T</h1></header><main><p>${words(40)}</p><h2>More</h2></main>`;
    expect(analyze(html).data.intro?.words).toBe(40);
  });

  it('wants a direct answer under each question', () => {
    const result = analyze(
      `<main><h1>T</h1><p>${words(40)}</p><h2>How long is it?</h2><p>${words(100)}</p><h2>¿Qué es?</h2><ul><li>Una cosa</li></ul><h2>What now?</h2></main>`,
    );
    expect(result.data.question_headings.map((q) => q.answered)).toEqual([false, true, false]);
    expect(ids(result)).toContain('questions_without_direct_answer');
  });

  it('finds the author and dates in meta tags, bylines and time elements', () => {
    expect(analyze('<meta name="author" content="Sam Lee">').data.author).toBe('Sam Lee');
    expect(analyze('<span class="post-author">Kim Roe</span>').data.author).toBe('Kim Roe');
    expect(analyze('<div class="authority">No</div>').data.author).toBeNull();
    expect(
      analyze('<meta property="article:published_time" content="2026-01-02T00:00:00Z">').data.dates,
    ).toEqual(['2026-01-02T00:00:00Z']);
    expect(analyze('<main><time>yesterday</time></main>').data.dates).toEqual([]);
  });

  it('stays fast on deeply nested empty markup', () => {
    const start = performance.now();
    analyze('<table><td>'.repeat(30_000));
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('counts words in scripts with and without spaces', () => {
    expect(countWords("It's 5 o'clock - now")).toBe(4);
    expect(countWords('水を沸かす')).toBe(3);
    expect(countWords('')).toBe(0);
  });
});
