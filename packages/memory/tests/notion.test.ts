/** normalizeNotionMarkup: fixtures shaped like imported Notion task bodies (no secrets). */
import { describe, expect, it } from 'vitest';
import { normalizeNotionMarkup } from '../src/index.js';

const FIXTURES: Array<{ name: string; input: string; output: string }> = [
  {
    name: 'inline emphasis, strikethrough and code',
    input:
      'Ship <b>slice 2</b> with <i>care</i>, drop <s>old plan</s>, run <code>pnpm test</code>.',
    output: 'Ship **slice 2** with *care*, drop ~~old plan~~, run `pnpm test`.',
  },
  {
    name: 'toggle with a title attribute',
    input:
      'Intro\n<toggle title="Acceptance criteria">\n- Tests pass\n- Docs updated\n</toggle>\nAfter',
    output: 'Intro\n\n### Acceptance criteria\n\n- Tests pass\n- Docs updated\n\nAfter',
  },
  {
    name: 'details with a summary',
    input: '<details><summary>Notes</summary>Keep the <b>old</b> refs working.</details>',
    output: '### Notes\n\nKeep the **old** refs working.\n',
  },
  {
    name: 'callout with an icon',
    input: 'Before\n<callout icon="💡">Remember the <i>migration</i>.\nTwo lines.</callout>\nAfter',
    output: 'Before\n\n> 💡 Remember the *migration*.\n> Two lines.\n\nAfter',
  },
  {
    name: 'mentions and page links',
    input:
      'See <mention-page url="https://www.notion.so/Sprint-board-abc123">Sprint board</mention-page> and <page url="https://www.notion.so/Roadmap-def456">Roadmap</page>, owner <mention-user url="https://www.notion.so/user-1"/>.',
    output:
      'See [Sprint board](https://www.notion.so/Sprint-board-abc123) and [Roadmap](https://www.notion.so/Roadmap-def456), owner [https://www.notion.so/user-1](https://www.notion.so/user-1).',
  },
  {
    name: 'line breaks and colour spans',
    input:
      'Line one<br>Line two<br/><span color="red">Red text</span> and <span style="color:blue">blue</span>',
    output: 'Line one\nLine two\nRed text and blue',
  },
  {
    name: 'unknown tags are kept as text',
    input: 'Keep <unknown-block id="1">this</unknown-block> and a < b > c.',
    output: 'Keep <unknown-block id="1">this</unknown-block> and a < b > c.',
  },
  {
    name: 'nested emphasis',
    input: '<b>Bold <i>and italic</i></b>',
    output: '**Bold *and italic***',
  },
];

describe('normalizeNotionMarkup', () => {
  it.each(FIXTURES)('$name', ({ input, output }) => {
    expect(normalizeNotionMarkup(input)).toBe(output);
  });

  it('is idempotent', () => {
    for (const { input } of FIXTURES) {
      const once = normalizeNotionMarkup(input);
      expect(normalizeNotionMarkup(once)).toBe(once);
    }
  });

  it('never drops words', () => {
    for (const { input } of FIXTURES) {
      const out = normalizeNotionMarkup(input);
      const words = input
        .replace(/<[^>]*>/g, ' ')
        .split(/[^A-Za-z0-9]+/)
        .filter((word) => word.length > 2);
      for (const word of words) expect(out).toContain(word);
    }
  });

  it('leaves plain Markdown alone', () => {
    const markdown = '# Title\n\n- **bold** item\n- `code`\n\n> quote';
    expect(normalizeNotionMarkup(markdown)).toBe(markdown);
  });
});
