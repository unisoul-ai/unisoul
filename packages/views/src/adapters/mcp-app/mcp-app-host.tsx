import { applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { useEffect, useMemo, type JSX, type ReactNode } from 'react';
import { ViewHostProvider, type ViewHost } from '../../host.js';
import type { SprintBoardViewState } from './controller.js';

/** The part of the View's state that comes from the host. */
export type McpAppHostState = Pick<
  SprintBoardViewState,
  'theme' | 'styles' | 'locale' | 'timeZone' | 'safeAreaInsets' | 'canOpenLinks'
>;

function systemTheme(): 'light' | 'dark' {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

/**
 * The MCP Apps chat adapter: puts the chat host's theme, style variables and
 * safe area on the document, and gives the views inside it the host's locale,
 * time zone and link opening.
 */
export function McpAppHost(props: {
  state: McpAppHostState;
  /** Asks the host to open a link. A sandboxed frame cannot open one itself. */
  openLink: (url: string) => void;
  children?: ReactNode;
}): JSX.Element {
  const { openLink } = props;
  const { styles, locale, timeZone, safeAreaInsets: insets, canOpenLinks } = props.state;
  const theme = props.state.theme ?? systemTheme();

  // The host's theme and style variables go on the document, so the shared
  // tokens pick them up and native controls follow the theme.
  useEffect(() => applyDocumentTheme(theme), [theme]);
  useEffect(() => {
    if (styles) applyHostStyleVariables(styles);
  }, [styles]);
  useEffect(() => {
    const { style } = document.body;
    style.padding = insets
      ? `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px`
      : '';
  }, [insets]);

  const host = useMemo<ViewHost>(
    () => ({
      theme,
      locale,
      timeZone,
      onLinkClick: canOpenLinks
        ? (url, event) => {
            event.preventDefault();
            openLink(url);
          }
        : undefined,
    }),
    [theme, locale, timeZone, canOpenLinks, openLink],
  );
  return <ViewHostProvider host={host}>{props.children}</ViewHostProvider>;
}
