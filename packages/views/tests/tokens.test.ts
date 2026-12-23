import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SPRINT_BOARD_CSS, VIEWS_CSS } from '../src/generated/views-css.js';
import {
  USB_TOKENS,
  usbTokensCss,
  usbTokenStyle,
  type UsbTokenDefinition,
  type UsbTokenOverrides,
} from '../src/tokens.js';

const tokens: readonly UsbTokenDefinition[] = USB_TOKENS;
const names = new Set(tokens.map((token) => token.name as string));
const css = usbTokensCss();
const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');

describe('shared tokens', () => {
  it('are unique and cover every group', () => {
    expect(names.size).toBe(tokens.length);
    expect(new Set(tokens.map((token) => token.group))).toEqual(
      new Set([
        'typography',
        'surface',
        'colour',
        'border',
        'spacing',
        'radius',
        'semantic',
        'status',
        'priority',
      ]),
    );
  });

  it('read the host variable first and fall back to the built-in value', () => {
    expect(css).toContain('--usb-bg: var(--color-background-primary, #ffffff);');
    expect(css).toContain('--usb-bg: var(--color-background-primary, #17181c);');
    expect(css).toContain('--usb-priority-urgent: #c62828;');
    // A card sits on the page in light and above it in dark.
    expect(css).toContain('--usb-card: var(--color-background-primary, #ffffff);');
    expect(css).toContain('--usb-card: var(--color-background-tertiary, #2b2e36);');
  });

  it('have no specificity, so any page rule on .usb wins', () => {
    const selectors = css.match(/^\s*[^\s@}-][^{;]*(?= \{$)/gm)?.map((line) => line.trim());
    expect(selectors).toEqual([
      ':where(.usb)',
      ":where(.usb[data-theme='dark'])",
      ':where(.usb:not([data-theme]))',
    ]);
  });

  it('are the only --usb-* names the stylesheets use, and all are used', () => {
    const sheets = read('styles/primitives.css') + read('board/sprint-board.css');
    const used = new Set(sheets.match(/--usb-[a-z-]+[a-z]/g));
    for (const name of used) expect(names, name).toContain(name);
    for (const name of names) {
      const inTokens = tokens.some((token) => token.value.includes(`var(${name})`));
      expect(used.has(name) || inTokens, `${name} is used`).toBe(true);
    }
    // Colours belong in the tokens, not in the rules.
    expect(sheets).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });

  it('are in the exported stylesheet, which loads nothing', () => {
    for (const name of names) expect(VIEWS_CSS).toContain(`${name}:`);
    expect(VIEWS_CSS).not.toMatch(/url\(|@import|@font-face|@tailwind|@apply/i);
    expect(SPRINT_BOARD_CSS).toBe(VIEWS_CSS);
  });
});

describe('usbTokenStyle', () => {
  it('keeps token overrides and drops anything else', () => {
    const overrides = {
      '--usb-bg': 'var(--paper)',
      '--usb-text': ' ',
      '--other': 'red',
      color: 'red',
    } as UsbTokenOverrides;
    expect(usbTokenStyle(overrides)).toEqual({ '--usb-bg': 'var(--paper)' });
  });

  it('is undefined with nothing to set', () => {
    expect(usbTokenStyle(undefined)).toBeUndefined();
    expect(usbTokenStyle({})).toBeUndefined();
  });
});

/** WCAG 2 contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5]
      .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

describe.each(['light', 'dark'] as const)('built-in %s colours', (theme) => {
  const colour = (name: string): string => {
    const token = tokens.find((candidate) => candidate.name === name);
    if (!token) throw new Error(`no token ${name}`);
    return theme === 'dark' ? (token.dark ?? token.value) : token.value;
  };
  const surfaces = ['--usb-bg', '--usb-surface', '--usb-card'];

  it('have text contrast of 4.5:1 or more', () => {
    for (const surface of surfaces) {
      for (const text of ['--usb-text', '--usb-muted', '--usb-link']) {
        expect(
          contrast(colour(text), colour(surface)),
          `${text} on ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const tone of ['info', 'success', 'warning', 'danger']) {
      expect(
        contrast(colour(`--usb-${tone}-text`), colour(`--usb-${tone}-bg`)),
        tone,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('have dot, bar and focus ring contrast of 3:1 or more', () => {
    const marks = tokens
      .filter(({ group }) => group === 'status' || group === 'priority')
      .map(({ name }) => name as string)
      .concat('--usb-accent', '--usb-ring');
    for (const mark of marks) {
      for (const surface of surfaces) {
        expect(
          contrast(colour(mark), colour(surface)),
          `${mark} on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
