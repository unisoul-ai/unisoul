'use client';

import { useMemo, type CSSProperties, type JSX, type MouseEvent, type ReactNode } from 'react';
import { ViewHostProvider, type ViewHost } from '../../host.js';
import { usbTokenStyle, type UsbTokenOverrides } from '../../tokens.js';

export interface WebViewHostProps {
  children?: ReactNode;
  /** Light or dark. Default: follows the reader's system setting. */
  theme?: 'light' | 'dark';
  /**
   * The page's own theme on the shared tokens, e.g.
   * `{ '--usb-bg': 'var(--paper)' }`. Reaches every view and primitive inside.
   */
  tokens?: UsbTokenOverrides;
  /** BCP 47 locale for dates and numbers. */
  locale?: string;
  /** IANA time zone for times. */
  timeZone?: string;
  /**
   * Called with the url when a reader plainly clicks a link in a view, to hand
   * it to the page's router. Return `false` to let the browser follow the
   * link, for example one to another site. Clicks that ask for a new tab or
   * window (Ctrl, Cmd, Shift, Alt or the middle button) stay with the browser.
   */
  onNavigate?: (url: string) => boolean | void;
  /** Where links open when the browser follows them. Default `_blank`. */
  linkTarget?: '_blank' | '_self';
  /** The widest the container gets, as a CSS length. Default: its parent's width. */
  maxWidth?: string;
  /** Extra class names for the container. */
  className?: string;
}

const isPlainClick = (event: MouseEvent): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * The web host adapter: a container that lets a web page show views and
 * primitives directly. It sets the shared tokens, stacks what is inside it,
 * and routes links. It makes no request and needs no framework.
 */
export function WebViewHost(props: WebViewHostProps): JSX.Element {
  const { children, theme, tokens, locale, timeZone, onNavigate, linkTarget } = props;
  const host = useMemo<ViewHost>(
    () => ({
      theme,
      tokens,
      locale,
      timeZone,
      linkTarget,
      onLinkClick: onNavigate
        ? (url, event) => {
            if (event.defaultPrevented || !isPlainClick(event)) return;
            if (onNavigate(url) !== false) event.preventDefault();
          }
        : undefined,
    }),
    [theme, tokens, locale, timeZone, linkTarget, onNavigate],
  );
  const style: CSSProperties = { ...usbTokenStyle(tokens), maxWidth: props.maxWidth };
  return (
    <div
      className={props.className ? `usb usb-host ${props.className}` : 'usb usb-host'}
      data-theme={theme}
      style={style}
    >
      <ViewHostProvider host={host}>{children}</ViewHostProvider>
    </div>
  );
}
