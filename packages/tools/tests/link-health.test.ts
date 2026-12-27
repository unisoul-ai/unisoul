import { describe, expect, it } from 'vitest';
import { analyzeLinkHealth, linksToCheck, type LinkResponse } from '../src/seo/index.js';
import { ids, page } from './helpers.js';

const answer = (status: number | null, extra: Partial<LinkResponse> = {}): LinkResponse => ({
  status,
  error: null,
  finalUrl: null,
  redirects: [],
  ...extra,
});
const hops = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ url: `https://acme.example/r${i}`, status: 301 }));
const anchors = (...urls: string[]) => page(urls.map((u) => `<a href="${u}">x</a>`).join(''));
const analyze = (responses: Record<string, LinkResponse>) =>
  analyzeLinkHealth(anchors(...Object.keys(responses)), new Map(Object.entries(responses)));

describe('linksToCheck', () => {
  it('keeps unique https links, internal ones first', () => {
    const links = linksToCheck(
      page(
        `<base href="https://acme.example/docs/"><a href="https://out.example/">o</a><a href="a#x">a</a><a href="a#y">again</a><a href="#top">t</a><a href="mailto:a@b.c">m</a><a href="javascript:void(0)">j</a><a href="http://old.example/">h</a><a href="https://www.acme.example/">w</a><a href="https://[bad">b</a><a>n</a>`,
      ),
    );
    expect(links.map((l) => l.url)).toEqual([
      'https://acme.example/docs/a',
      'https://www.acme.example/',
      'https://out.example/',
    ]);
  });

  it('never returns more than 50 by default', () => {
    const many = anchors(...Array.from({ length: 80 }, (_, i) => `/p${i}`));
    expect(linksToCheck(many)).toHaveLength(50);
  });

  it('calls a link nofollow only when every copy is', () => {
    const [a, b] = linksToCheck(
      page(
        '<a rel="nofollow" href="/a">1</a><a href="/a">2</a><a rel="noopener ugc" href="/b">3</a>',
      ),
    );
    expect([a?.nofollow, b?.nofollow]).toEqual([false, true]);
  });
});

describe('analyzeLinkHealth', () => {
  it('gives working links full marks', () => {
    const result = analyze({
      'https://acme.example/a': answer(200),
      'https://out.example/': answer(200, { redirects: hops(1) }),
    });
    expect(result.findings).toEqual([]);
    expect(result.score).toBe(100);
  });

  it('scores broken links, chains and nofollow', () => {
    const result = analyzeLinkHealth(
      page(
        '<a href="/ok">a</a><a href="/gone">b</a><a href="/chain">c</a><a rel=nofollow href="/moved">d</a><a href="https://dead.example/">e</a><a href="https://fine.example/">f</a><a href="http://old.example/">g</a>',
      ),
      new Map([
        ['https://acme.example/ok', answer(200)],
        ['https://acme.example/gone', answer(404)],
        ['https://acme.example/chain', answer(200, { redirects: hops(2) })],
        ['https://acme.example/moved', answer(200, { redirects: hops(1) })],
        ['https://dead.example/', answer(null, { error: 'dns_failed' })],
        ['https://fine.example/', answer(200)],
      ]),
    );
    expect({
      score: result.score,
      findings: result.findings.map((f) => [f.id, f.severity, f.impact]),
      states: result.data.links.map((l) => l.state),
    }).toMatchSnapshot();
  });

  it.each([
    [answer(404), 'broken'],
    [answer(410), 'broken'],
    [answer(500), 'broken'],
    [answer(null, { error: 'too_many_redirects' }), 'broken'],
    [answer(null, { error: 'blocked_address' }), 'broken'],
    [answer(403), 'unverified'],
    [answer(429), 'unverified'],
    [answer(503), 'unverified'],
    [answer(null, { error: 'timeout' }), 'unverified'],
    [answer(null, { error: 'scheme_not_allowed', redirects: hops(1) }), 'unverified'],
  ])('classifies %j as %s', (response, state) => {
    const result = analyze({ 'https://out.example/': response });
    expect(result.data.links[0]?.state).toBe(state);
  });

  it('does not lower the score for links it could not verify or did not reach', () => {
    const result = analyzeLinkHealth(
      anchors('/a', '/b', '/c'),
      new Map([
        ['https://acme.example/a', answer(200)],
        ['https://acme.example/b', answer(403)],
      ]),
    );
    expect(result.score).toBe(100);
    expect(ids(result)).toEqual(['links_not_checked', 'unverified_links']);
  });

  it('reports a page without links', () => {
    const result = analyzeLinkHealth(page('<p>Hi</p>'), new Map());
    expect(result.score).toBe(50);
    expect(ids(result)).toEqual(['no_links']);
  });
});
