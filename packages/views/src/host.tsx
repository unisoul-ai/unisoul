'use client';

import { createContext, useContext, type JSX, type MouseEvent, type ReactNode } from 'react';
import { safeUrl } from './board/format.js';
import type { UsbTokenOverrides } from './tokens.js';

/**
 * What a host gives the views it shows. Host adapters fill it in (the MCP Apps
 * chat adapter and `WebViewHost`); views read it and never know which host
 * they are in. Every field is optional: with no host, a view uses its props
 * and its defaults.
 */
export interface ViewHost {
  /** Light or dark. Left out: the reader's system setting. */
  theme?: 'light' | 'dark';
  /** Values for the shared tokens. */
  tokens?: UsbTokenOverrides;
  /** BCP 47 locale for dates and numbers. */
  locale?: string;
  /** IANA time zone for times. */
  timeZone?: string;
  /**
   * Called when a link in a view is clicked. Call `event.preventDefault()` to
   * handle it; otherwise the browser follows it.
   */
  onLinkClick?: (url: string, event: MouseEvent<HTMLAnchorElement>) => void;
  /** Where links open. Default `_blank`. */
  linkTarget?: '_blank' | '_self';
}

const NO_HOST: ViewHost = {};
const ViewHostContext = createContext<ViewHost>(NO_HOST);

/** Gives the views inside it a host. Used by the host adapters. */
export function ViewHostProvider(props: { host: ViewHost; children?: ReactNode }): JSX.Element {
  return <ViewHostContext.Provider value={props.host}>{props.children}</ViewHostContext.Provider>;
}

/** The host a view is shown in. An empty object when there is none. */
export function useViewHost(): ViewHost {
  return useContext(ViewHostContext);
}

/**
 * A link that opens the way the host wants. Only absolute `http` and `https`
 * urls become links; anything else is shown as text.
 */
export function ViewLink(props: { href: string | null; children: ReactNode }): JSX.Element {
  const { onLinkClick, linkTarget = '_blank' } = useViewHost();
  const url = safeUrl(props.href);
  if (!url) return <>{props.children}</>;
  return (
    <a
      href={url}
      target={linkTarget}
      rel="noopener noreferrer"
      onClick={onLinkClick ? (event) => onLinkClick(url, event) : undefined}
    >
      {props.children}
    </a>
  );
}
