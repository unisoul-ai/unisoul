/**
 * The shared visual tokens: every `--usb-*` custom property the primitives and
 * the views read. This list is the one source. The build writes the token
 * stylesheet (`tokens.css`) from it. No React and no DOM, so any page or build
 * script can import it.
 */

export type UsbTokenGroup =
  | 'typography'
  | 'surface'
  | 'colour'
  | 'border'
  | 'spacing'
  | 'radius'
  | 'semantic'
  | 'status'
  | 'priority';

export interface UsbTokenDefinition {
  /** The custom property, e.g. `--usb-bg`. */
  name: `--usb-${string}`;
  group: UsbTokenGroup;
  /** The MCP Apps host style variable read first, when there is one. */
  host?: `--${string}`;
  /** The host variable read in dark, when it is not `host`. */
  darkHost?: `--${string}`;
  /** The built-in value, and the one used in light. */
  value: string;
  /** The built-in value in dark. Left out when it is the same. */
  dark?: string;
}

export const USB_TOKENS = [
  // Typography
  {
    name: '--usb-font',
    group: 'typography',
    host: '--font-sans',
    value: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  },
  {
    name: '--usb-font-mono',
    group: 'typography',
    host: '--font-mono',
    value: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
  },
  { name: '--usb-text-size', group: 'typography', host: '--font-text-sm-size', value: '0.875rem' },
  { name: '--usb-small-size', group: 'typography', host: '--font-text-xs-size', value: '0.75rem' },
  {
    name: '--usb-title-size',
    group: 'typography',
    host: '--font-heading-sm-size',
    value: '1.125rem',
  },
  { name: '--usb-line-height', group: 'typography', value: '1.45' },
  { name: '--usb-weight-medium', group: 'typography', host: '--font-weight-medium', value: '500' },
  {
    name: '--usb-weight-strong',
    group: 'typography',
    host: '--font-weight-semibold',
    value: '600',
  },

  // Surfaces
  {
    name: '--usb-bg',
    group: 'surface',
    host: '--color-background-primary',
    value: '#ffffff',
    dark: '#17181c',
  },
  {
    name: '--usb-surface',
    group: 'surface',
    host: '--color-background-secondary',
    value: '#f3f4f6',
    dark: '#22242a',
  },
  {
    name: '--usb-card',
    group: 'surface',
    host: '--color-background-primary',
    darkHost: '--color-background-tertiary',
    value: '#ffffff',
    dark: '#2b2e36',
  },
  { name: '--usb-shadow', group: 'surface', host: '--shadow-hairline', value: 'none' },

  // Text, links and accents
  {
    name: '--usb-text',
    group: 'colour',
    host: '--color-text-primary',
    value: '#16181d',
    dark: '#f1f2f4',
  },
  {
    name: '--usb-muted',
    group: 'colour',
    host: '--color-text-secondary',
    value: '#4b5160',
    dark: '#b6bac4',
  },
  {
    name: '--usb-link',
    group: 'colour',
    host: '--color-text-info',
    value: '#1d4ed8',
    dark: '#9dbdff',
  },
  {
    name: '--usb-accent',
    group: 'colour',
    host: '--color-ring-primary',
    value: '#1d4ed8',
    dark: '#8fb4ff',
  },

  // Borders
  {
    name: '--usb-border',
    group: 'border',
    host: '--color-border-primary',
    value: '#d3d6dd',
    dark: '#454955',
  },
  {
    name: '--usb-ring',
    group: 'border',
    host: '--color-ring-primary',
    value: '#1d4ed8',
    dark: '#8fb4ff',
  },

  // Spacing
  { name: '--usb-space-xs', group: 'spacing', value: '0.25rem' },
  { name: '--usb-space-sm', group: 'spacing', value: '0.5rem' },
  { name: '--usb-space-md', group: 'spacing', value: '0.75rem' },
  { name: '--usb-space-lg', group: 'spacing', value: '1rem' },
  { name: '--usb-space-xl', group: 'spacing', value: '1.5rem' },
  { name: '--usb-gap', group: 'spacing', value: 'var(--usb-space-md)' },
  { name: '--usb-column-width', group: 'spacing', value: '15rem' },

  // Radii
  { name: '--usb-radius', group: 'radius', host: '--border-radius-md', value: '8px' },
  { name: '--usb-radius-small', group: 'radius', host: '--border-radius-sm', value: '4px' },
  { name: '--usb-radius-full', group: 'radius', host: '--border-radius-full', value: '999px' },

  // Semantic pairs: text on its own background
  {
    name: '--usb-info-bg',
    group: 'semantic',
    host: '--color-background-info',
    value: '#e6eefc',
    dark: '#1c2c4f',
  },
  {
    name: '--usb-info-text',
    group: 'semantic',
    host: '--color-text-info',
    value: '#173b8f',
    dark: '#cfe0ff',
  },
  {
    name: '--usb-success-bg',
    group: 'semantic',
    host: '--color-background-success',
    value: '#e0f4e8',
    dark: '#143a27',
  },
  {
    name: '--usb-success-text',
    group: 'semantic',
    host: '--color-text-success',
    value: '#12583a',
    dark: '#b9f0d0',
  },
  {
    name: '--usb-warning-bg',
    group: 'semantic',
    host: '--color-background-warning',
    value: '#fdf1d3',
    dark: '#46350a',
  },
  {
    name: '--usb-warning-text',
    group: 'semantic',
    host: '--color-text-warning',
    value: '#6b4400',
    dark: '#ffe3a1',
  },
  {
    name: '--usb-danger-bg',
    group: 'semantic',
    host: '--color-background-danger',
    value: '#fde7e7',
    dark: '#4d1c1c',
  },
  {
    name: '--usb-danger-text',
    group: 'semantic',
    host: '--color-text-danger',
    value: '#8f1d1d',
    dark: '#ffd0d0',
  },

  // Task statuses: the dot beside the label
  {
    name: '--usb-status-not-started',
    group: 'status',
    host: '--color-text-secondary',
    value: '#5d6472',
    dark: '#a3a9b6',
  },
  {
    name: '--usb-status-in-progress',
    group: 'status',
    host: '--color-text-info',
    value: '#1d4ed8',
    dark: '#8fb4ff',
  },
  {
    name: '--usb-status-waiting',
    group: 'status',
    host: '--color-text-warning',
    value: '#8a6d00',
    dark: '#e6c84f',
  },
  { name: '--usb-status-on-hold', group: 'status', value: '#7a4fb5', dark: '#c9a6ff' },
  {
    name: '--usb-status-done',
    group: 'status',
    host: '--color-text-success',
    value: '#1b7f4b',
    dark: '#6fd39b',
  },
  {
    name: '--usb-status-archived',
    group: 'status',
    host: '--color-text-tertiary',
    value: '#747a87',
    dark: '#8f95a2',
  },

  // Task priorities: the dot beside the label
  { name: '--usb-priority-urgent', group: 'priority', value: '#c62828', dark: '#ff8a80' },
  { name: '--usb-priority-high', group: 'priority', value: '#c2570c', dark: '#ffab66' },
  { name: '--usb-priority-medium', group: 'priority', value: '#8a6d00', dark: '#e6c84f' },
  { name: '--usb-priority-low', group: 'priority', value: '#5d6472', dark: '#a3a9b6' },
] as const satisfies readonly UsbTokenDefinition[];

/** The name of a shared token, e.g. `--usb-bg`. */
export type UsbTokenName = (typeof USB_TOKENS)[number]['name'];

/**
 * Values a host page gives the tokens, e.g. `{ '--usb-bg': 'var(--paper)' }`.
 * A value set here is used in light and in dark.
 */
export type UsbTokenOverrides = Partial<Record<UsbTokenName, string>>;

const NAMES: ReadonlySet<string> = new Set(USB_TOKENS.map((token) => token.name));

/**
 * The overrides as an inline style object. Names that are not tokens and empty
 * values are left out, so overrides can only set `--usb-*` tokens.
 */
export function usbTokenStyle(
  overrides: UsbTokenOverrides | undefined,
): Record<string, string> | undefined {
  if (!overrides) return undefined;
  const entries = Object.entries(overrides).filter(
    (entry): entry is [string, string] =>
      NAMES.has(entry[0]) && typeof entry[1] === 'string' && entry[1].trim() !== '',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * The token stylesheet. The selectors are in `:where()`, so they have no
 * specificity: any `.usb { --usb-bg: … }` rule on a page wins, in light and in
 * dark, wherever the page loads it.
 */
export function usbTokensCss(): string {
  const tokens: readonly UsbTokenDefinition[] = USB_TOKENS;
  const declare = (name: string, host: string | undefined, value: string) =>
    `${name}: ${host ? `var(${host}, ${value})` : value};`;
  const base = tokens.map((token) => declare(token.name, token.host, token.value));
  const dark = tokens.flatMap((token) =>
    token.dark === undefined ? [] : [declare(token.name, token.darkHost ?? token.host, token.dark)],
  );
  const rule = (selector: string, lines: string[], indent = '') =>
    [`${indent}${selector} {`, ...lines.map((line) => `${indent}  ${line}`), `${indent}}`].join(
      '\n',
    );
  return [
    rule(':where(.usb)', base),
    rule(":where(.usb[data-theme='dark'])", dark),
    `@media (prefers-color-scheme: dark) {\n${rule(':where(.usb:not([data-theme]))', dark, '  ')}\n}`,
    '',
  ].join('\n\n');
}
