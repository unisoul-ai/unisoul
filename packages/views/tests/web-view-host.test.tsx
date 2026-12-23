// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPRINT_VIEW_V1_FIXTURES, SPRINT_VIEW_V1_FIXTURE_AS_OF } from '../src/fixtures.js';
import {
  Progress,
  SprintBoard,
  useViewHost,
  ViewLink,
  WebViewHost,
  type WebViewHostProps,
} from '../src/react.js';
import { expectNoAxeViolations } from './axe.js';

afterEach(cleanup);

const NOW = Date.parse(SPRINT_VIEW_V1_FIXTURE_AS_OF);
const LINK = 'https://example.com/tasks/3';

function show(props: WebViewHostProps = {}) {
  const { container } = render(
    <main>
      <WebViewHost locale="en-GB" timeZone="UTC" {...props}>
        <SprintBoard view={SPRINT_VIEW_V1_FIXTURES.full} now={NOW} headingLevel={1} />
        <Progress label="Tasks done" value={1} max={8} />
      </WebViewHost>
    </main>,
  );
  const host = container.querySelector<HTMLElement>('.usb-host')!;
  return { container, host, board: host.querySelector<HTMLElement>('section.usb')! };
}

const link = () => screen.getByRole('link', { name: 'Fix the sign-in error' });

/** Clicks the link. True when the click was left to the browser. */
function click(init: MouseEventInit = {}): boolean {
  const event = createEvent.click(link(), { button: 0, ...init });
  fireEvent(link(), event);
  return !event.defaultPrevented;
}

describe('WebViewHost', () => {
  it('gives views its theme, locale, time zone and token values', () => {
    const { host, board } = show({ theme: 'dark', tokens: { '--usb-bg': 'var(--paper)' } });
    for (const element of [host, board]) {
      expect(element.getAttribute('data-theme')).toBe('dark');
      expect(element.style.getPropertyValue('--usb-bg')).toBe('var(--paper)');
    }
    expect(screen.getByText('14 Jan 2026, 09:30 UTC')).toBeTruthy();
  });

  it('follows the system theme and sets no tokens by default', () => {
    const { host, board } = show();
    for (const element of [host, board]) {
      expect(element.hasAttribute('data-theme')).toBe(false);
      expect(element.style.length).toBe(0);
    }
  });

  it('takes a widest size and a class name', () => {
    const { host } = show({ maxWidth: '60rem', className: 'my-board' });
    expect(host.className).toBe('usb usb-host my-board');
    expect(host.style.maxWidth).toBe('60rem');
  });

  it("lets a view's own props win", () => {
    const onNavigate = vi.fn();
    const onOpenLink = vi.fn();
    const { container } = render(
      <WebViewHost theme="dark" onNavigate={onNavigate}>
        <SprintBoard
          view={SPRINT_VIEW_V1_FIXTURES.full}
          theme="light"
          onOpenLink={onOpenLink}
          now={NOW}
        />
      </WebViewHost>,
    );
    expect(container.querySelector('section.usb')?.getAttribute('data-theme')).toBe('light');
    expect(click()).toBe(false);
    expect(onOpenLink).toHaveBeenCalledWith(LINK);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  describe('links', () => {
    it('are left to the browser, in a new tab, with no onNavigate', () => {
      show();
      expect(link().getAttribute('target')).toBe('_blank');
      expect(click()).toBe(true);
    });

    it('go to onNavigate on a plain click', () => {
      const onNavigate = vi.fn();
      show({ onNavigate, linkTarget: '_self' });
      expect(link().getAttribute('target')).toBe('_self');
      expect(click()).toBe(false);
      expect(onNavigate).toHaveBeenCalledWith(LINK);
    });

    it('go back to the browser when onNavigate returns false', () => {
      show({ onNavigate: () => false });
      expect(click()).toBe(true);
    });

    it.each([
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ])('stay with the browser on a click with %o', (init) => {
      const onNavigate = vi.fn();
      show({ onNavigate });
      expect(click(init)).toBe(true);
      expect(onNavigate).not.toHaveBeenCalled();
    });

    it('are text when the url is not http or https', () => {
      render(<ViewLink href="javascript:alert(1)">Bad</ViewLink>);
      expect(screen.getByText('Bad')).toBeTruthy();
      expect(screen.queryByRole('link')).toBeNull();
    });
  });

  it('is optional: with no adapter a view has an empty host', () => {
    const Probe = () => <p>{JSON.stringify(useViewHost())}</p>;
    render(<Probe />);
    expect(screen.getByText('{}')).toBeTruthy();
  });

  it('renders on a server', () => {
    const html = renderToString(
      <WebViewHost theme="light" locale="en-GB" timeZone="UTC">
        <SprintBoard view={SPRINT_VIEW_V1_FIXTURES.full} now={NOW} />
      </WebViewHost>,
    );
    expect(html).toContain('Example sprint');
    expect(html).toContain('data-theme="light"');
  });

  it.each(['light', 'dark'] as const)('has no axe violations in %s', async (theme) => {
    const { container } = show({ theme });
    await expectNoAxeViolations(container);
  });
});
