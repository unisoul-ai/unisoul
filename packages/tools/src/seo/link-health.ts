import type { FetchErrorCode } from '../fetcher.js';
import { pageLinks, parsePage, type PageContent, type PageLink } from './page.js';
import { sample, Scorecard, type Analysis, type Issue } from './scorecard.js';

export const MAX_LINKS = 50;

/** What happened when a link was requested. */
export interface LinkResponse {
  /** Null when no response arrived; `error` says why. */
  status: number | null;
  error: FetchErrorCode | null;
  finalUrl: string | null;
  redirects: readonly { url: string; status: number }[];
}

export type LinkState = 'ok' | 'redirect' | 'broken' | 'unverified' | 'not_https' | 'not_checked';

export interface LinkHealthData {
  links_found: number;
  links_checked: number;
  links: {
    url: string;
    text: string;
    internal: boolean;
    nofollow: boolean;
    state: LinkState;
    status: number | null;
    error: string | null;
    redirects: number;
    final_url: string | null;
  }[];
}

/** Links worth requesting, internal ones first. `http://` links are reported, not requested. */
export function linksToCheck(page: PageContent, max = MAX_LINKS): PageLink[] {
  const links = pageLinks(parsePage(page)).filter((l) => l.url.startsWith('https:'));
  return [...links.filter((l) => l.internal), ...links.filter((l) => !l.internal)].slice(0, max);
}

function linkState(link: PageLink, response: LinkResponse | undefined): LinkState {
  if (link.url.startsWith('http:')) return 'not_https';
  if (!response) return 'not_checked';
  const { status, error, redirects } = response;
  if (status === null) {
    const broken = ['dns_failed', 'too_many_redirects', 'invalid_redirect', 'blocked_address'];
    return error !== null && broken.includes(error) ? 'broken' : 'unverified';
  }
  // Sites often answer automated requests with these, so they don't prove a link is broken.
  if ([401, 402, 403, 405, 406, 408, 429, 451, 503, 999].includes(status)) return 'unverified';
  if (status >= 400) return 'broken';
  return redirects.length > 0 ? 'redirect' : 'ok';
}

/** Broken links, redirect chains and nofollow, from responses that were already collected. */
export function analyzeLinkHealth(
  content: PageContent,
  responses: ReadonlyMap<string, LinkResponse>,
): Analysis<LinkHealthData> {
  const card = new Scorecard();
  const links = pageLinks(parsePage(content)).map((link) => {
    const response = responses.get(link.url);
    return { link, response, state: linkState(link, response) };
  });
  const checked = links.filter((l) => !['not_https', 'not_checked'].includes(l.state));
  const describe = (l: (typeof links)[number]) =>
    `${l.link.url}: ${l.response?.status == null ? (l.response?.error ?? 'no response') : `HTTP ${l.response.status}`}`;

  card.check('has_links', 'Page has links', 5, [
    links.length === 0 && {
      id: 'no_links',
      severity: 'medium',
      loss: 0.5,
      title: 'The page has no links',
      detail: 'Visitors and crawlers reach a dead end here.',
      fix: 'Link to related pages on your site and to the sources you rely on.',
    },
  ]);

  for (const [internal, id, label, weight] of [
    [true, 'internal_links', 'internal', 40],
    [false, 'outbound_links', 'outbound', 25],
  ] as const) {
    const group = checked.filter((l) => l.link.internal === internal && l.state !== 'unverified');
    const title = `${internal ? 'Internal' : 'Outbound'} links work`;
    if (group.length === 0) {
      card.notApplicable(id, title, weight);
      continue;
    }
    const broken = group.filter((l) => l.state === 'broken');
    card.check(id, title, weight, [
      broken.length > 0 && {
        id: `broken_${label}_links`,
        severity: internal ? 'high' : 'medium',
        // One broken link already matters; the rest scales with their share.
        loss: Math.min(1, 0.25 + (2 * broken.length) / group.length),
        title: `${broken.length} broken ${label} link${broken.length === 1 ? '' : 's'}`,
        detail: 'These links lead to an error, so visitors and crawlers get nothing.',
        fix: internal
          ? 'Update each link to a working page, or redirect the old URL.'
          : 'Replace each link with a working source, or remove it.',
        evidence: sample(broken.map(describe), 10),
      },
    ]);
  }

  const working = checked.filter((l) => l.state === 'ok' || l.state === 'redirect');
  if (working.length === 0)
    card.notApplicable('link_redirects', 'Links go straight to the page', 15);
  else {
    const chains = working.filter((l) => (l.response?.redirects.length ?? 0) > 1);
    const single = working.filter((l) => l.link.internal && l.response?.redirects.length === 1);
    const route = (l: (typeof links)[number]) => `${l.link.url} -> ${l.response?.finalUrl ?? '?'}`;
    card.check('link_redirects', 'Links go straight to the page', 15, [
      chains.length > 0 && {
        id: 'link_redirect_chains',
        severity: 'medium',
        loss: Math.min(1, 0.3 + chains.length / working.length),
        title: `${chains.length} link${chains.length === 1 ? '' : 's'} go through a redirect chain`,
        detail: 'Two or more redirects slow visitors down, and crawlers may give up.',
        fix: 'Link to the final URL.',
        evidence: sample(chains.map(route)),
      },
      single.length > 0 && {
        id: 'internal_link_redirects',
        severity: 'low',
        loss: Math.min(0.5, single.length / working.length),
        title: `${single.length} internal link${single.length === 1 ? '' : 's'} redirect`,
        detail: 'You control these links, so they can point at the right page directly.',
        fix: 'Link to the final URL.',
        evidence: sample(single.map(route)),
      },
    ]);
  }

  const own = links.filter((l) => l.link.internal);
  if (own.length === 0)
    card.notApplicable('internal_nofollow', 'Internal links can be followed', 10);
  else {
    const nofollow = own.filter((l) => l.link.nofollow);
    card.check('internal_nofollow', 'Internal links can be followed', 10, [
      nofollow.length > 0 && {
        id: 'internal_links_nofollow',
        severity: 'medium',
        loss: nofollow.length / own.length,
        title: `${nofollow.length} internal link${nofollow.length === 1 ? ' is' : 's are'} nofollow`,
        detail: 'This tells search engines not to trust or follow links to your own pages.',
        fix: 'Remove rel="nofollow" from links to your own site.',
        evidence: sample(nofollow.map((l) => l.link.url)),
      },
    ]);
  }

  if (links.length > 0) {
    const insecure = links.filter((l) => l.state === 'not_https');
    const unverified = links.filter((l) => l.state === 'unverified');
    const skipped = links.filter((l) => l.state === 'not_checked');
    const issues: (Issue | false)[] = [
      insecure.length > 0 && {
        id: 'insecure_links',
        severity: 'low',
        loss: insecure.length / links.length,
        title: `${insecure.length} link${insecure.length === 1 ? ' uses' : 's use'} http://`,
        detail: 'They were not requested, because this tool only makes HTTPS requests.',
        fix: 'Change them to https://.',
        evidence: sample(insecure.map((l) => l.link.url)),
      },
      unverified.length > 0 && {
        id: 'unverified_links',
        severity: 'info',
        loss: 0,
        title: `${unverified.length} link${unverified.length === 1 ? '' : 's'} could not be verified`,
        detail: 'The site timed out or refuses automated requests. The links may be fine.',
        fix: 'Open them in a browser to check.',
        evidence: sample(unverified.map(describe)),
      },
      skipped.length > 0 && {
        id: 'links_not_checked',
        severity: 'info',
        loss: 0,
        title: `${skipped.length} link${skipped.length === 1 ? ' was' : 's were'} not checked`,
        detail: `The run stops at its link limit (at most ${MAX_LINKS}), internal links first.`,
        fix: 'Audit other pages separately to cover more links.',
      },
    ];
    card.check('https_links', 'Links use HTTPS', 5, issues);
  }

  return card.finish({
    links_found: links.length,
    links_checked: checked.length,
    links: links.slice(0, 200).map(({ link, response, state }) => ({
      ...link,
      state,
      status: response?.status ?? null,
      error: response?.error ?? null,
      redirects: response?.redirects.length ?? 0,
      final_url: response?.finalUrl ?? null,
    })),
  });
}
