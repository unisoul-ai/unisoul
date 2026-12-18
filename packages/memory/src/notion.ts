/**
 * Notion-flavoured markup to plain Markdown. Pure and idempotent: running it
 * twice gives the same result. It never drops text: tags it does not know are
 * kept as written.
 *
 * - `<b>`/`<strong>`, `<i>`/`<em>`, `<s>`/`<del>`/`<strike>` and `<code>`
 *   become Markdown emphasis, strikethrough and inline code.
 * - `<toggle>`/`<details>` become a heading (from `<summary>` or the toggle's
 *   title attribute) followed by the content.
 * - `<callout>` becomes a blockquote.
 * - `<mention-page url="...">Title</mention-page>` (any `mention-*`),
 *   `<page url="...">Title</page>` and `<database url="...">` become Markdown
 *   links; `<mention-date start="..." end="...">` becomes its dates.
 * - Children indented under a toggle or callout lose one level of indent.
 * - `<br>` becomes a space (it is a soft break inside a block, and a newline
 *   would split a list item or table row); colour `<span>`s and `<u>` keep only
 *   their text; `{color="..."}` block attributes are removed.
 * - Fenced code blocks and inline code are never changed.
 */

const KNOWN_PAIRED = [
  'b',
  'strong',
  'i',
  'em',
  's',
  'del',
  'strike',
  'code',
  'span',
  'u',
  'callout',
  'toggle',
  'details',
  'summary',
  'page',
];

function attr(attrs: string, name: string): string | null {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
  if (!match) return null;
  return match[2] ?? match[3] ?? match[4] ?? null;
}

/** Only &nbsp;: decoding &amp; or &lt; could turn escaped text into markup on a second pass. */
function decodeEntities(text: string): string {
  return text.replace(/&nbsp;/g, ' ');
}

/** Wrap `inner` in a Markdown marker, keeping surrounding spaces outside it. */
function wrap(marker: string, inner: string): string {
  const leading = /^\s*/.exec(inner)![0];
  const trailing = /\s*$/.exec(inner)![0];
  const core = inner.trim();
  if (!core) return inner;
  return `${leading}${marker}${core}${marker}${trailing}`;
}

/** Remove one level of tab or 2-to-4-space indent from each line (Notion indents children). */
function dedent(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/^(\t| {2,4})/, ''))
    .join('\n');
}

/**
 * Swap fenced code blocks and inline code spans for placeholders, so nothing
 * inside them is rewritten. Returns the protected text and a restore function.
 */
function protectCode(input: string): { text: string; restore: (text: string) => string } {
  const saved: string[] = [];
  const hold = (code: string): string => {
    saved.push(code);
    return `\uE001${saved.length - 1}\uE001`;
  };
  const lines = input.split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  let block: string[] = [];
  for (const line of lines) {
    const opener = /^\s*(```+|~~~+)/.exec(line);
    if (fence === null && opener) {
      fence = opener[1]!;
      block = [line];
      continue;
    }
    if (fence !== null) {
      block.push(line);
      if (line.trim().startsWith(fence)) {
        out.push(hold(block.join('\n')));
        fence = null;
      }
      continue;
    }
    out.push(line.replace(/(`+)(?:(?!\1)[^\n])+?\1(?!`)/g, (code) => hold(code)));
  }
  // An unclosed fence runs to the end, as in Markdown.
  if (fence !== null) out.push(hold(block.join('\n')));
  return {
    text: out.join('\n'),
    restore: (text) =>
      text.replace(/\uE001(\d+)\uE001/g, (_m, index: string) => saved[Number(index)]!),
  };
}

function quote(block: string): string {
  return block
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

/** Replace innermost pairs of `tag` until none are left. */
function replacePairs(
  input: string,
  tags: readonly string[],
  render: (tag: string, attrs: string, inner: string) => string,
): string {
  const names = tags.join('|');
  // Innermost first: the content cannot contain another opening tag of the same set.
  const pattern = new RegExp(
    `<(${names})(\\s[^>]*)?>((?:(?!<(?:${names})(?:\\s[^>]*)?>)[\\s\\S])*?)</\\1\\s*>`,
    'gi',
  );
  let out = input;
  for (let guard = 0; guard < 50; guard += 1) {
    const next = out.replace(
      pattern,
      (_all, tag: string, attrs: string | undefined, inner: string) =>
        render(tag.toLowerCase(), attrs ?? '', inner),
    );
    if (next === out) break;
    out = next;
  }
  return out;
}

export function normalizeNotionMarkup(markdown: string): string {
  if (typeof markdown !== 'string' || !/[<{&]/.test(markdown)) {
    return markdown;
  }
  const code = protectCode(markdown.replace(/\r\n/g, '\n'));
  let out = code.text;

  // Soft line breaks inside a block.
  out = out.replace(/<br\s*\/?>/gi, ' ');
  // Block colour attributes: `Heading {color="blue"}`.
  out = out.replace(/[ \t]*\{\s*color\s*=\s*"[^"]*"\s*\}/gi, '');
  // Date mentions become their dates.
  out = out.replace(
    /<mention-date\b([^>]*?)\/?>(?:<\/mention-date\s*>)?/gi,
    (all, attrs: string) => {
      const start = attr(attrs, 'start');
      const end = attr(attrs, 'end');
      return start ? (end ? `${start} – ${end}` : start) : all;
    },
  );

  // Mentions and page links: <mention-page url="...">Title</mention-page>, self-closing too.
  out = out.replace(
    /<(mention-[a-z-]+|page|database)(\s[^>]*)?\/>/gi,
    (all, _tag: string, attrs: string | undefined) => {
      const url = attr(attrs ?? '', 'url') ?? attr(attrs ?? '', 'href');
      const title = attr(attrs ?? '', 'title') ?? attr(attrs ?? '', 'name');
      if (!url) return title ?? all;
      return `[${title ?? url}](${url})`;
    },
  );
  out = replacePairs(out, ['mention-[a-z-]+', 'database'], (_tag, attrs, inner) => {
    const url = attr(attrs, 'url') ?? attr(attrs, 'href');
    const text = inner.trim() || attr(attrs, 'title') || url || '';
    return url ? `[${text}](${url})` : inner;
  });

  out = replacePairs(out, KNOWN_PAIRED, (tag, attrs, inner) => {
    switch (tag) {
      case 'b':
      case 'strong':
        return wrap('**', inner);
      case 'i':
      case 'em':
        return wrap('*', inner);
      case 's':
      case 'del':
      case 'strike':
        return wrap('~~', inner);
      case 'code':
        return inner.includes('`') ? wrap('``', ` ${inner} `) : wrap('`', inner);
      case 'span':
      case 'u':
        return inner;
      case 'callout': {
        const icon = attr(attrs, 'icon');
        const body = dedent(inner.replace(/^\n+|\s+$/g, '')).trim();
        return `\n${quote(`${icon ? `${icon} ` : ''}${body}`)}\n`;
      }
      case 'summary':
        return `\uE000summary\uE000${inner.trim()}\uE000`;
      case 'page': {
        const url = attr(attrs, 'url') ?? attr(attrs, 'href');
        return url ? `[${inner.trim() || url}](${url})` : inner;
      }
      default: {
        // toggle / details: a heading, then the content.
        let title = attr(attrs, 'title') ?? '';
        let body = inner;
        const summary = /\uE000summary\uE000([\s\S]*?)\uE000/.exec(body);
        if (summary) {
          title = title || summary[1]!.trim();
          body = body.replace(summary[0], '');
        }
        const content = dedent(body.replace(/^\n+|\n+$/g, ''));
        if (!title) {
          const lines = content.split('\n');
          title = lines.shift()?.trim() ?? '';
          return `\n### ${title}\n\n${lines.join('\n').trim()}\n`.replace(/\n{3,}/g, '\n\n');
        }
        return `\n### ${title}\n\n${content.trim()}\n`.replace(/\n{3,}/g, '\n\n');
      }
    }
  });

  // A summary outside a toggle keeps its text.
  out = out.replace(/\uE000summary\uE000([\s\S]*?)\uE000/g, '$1');
  // Unpaired colour spans and stray closing tags of known wrappers: keep the text.
  out = out.replace(/<span(\s[^>]*)?>/gi, '').replace(/<\/span\s*>/gi, '');
  out = decodeEntities(out);
  out = code.restore(out);
  // Tidy the blank lines the block conversions add, but keep content.
  out = out.replace(/\n{3,}/g, '\n\n');
  if (!markdown.startsWith('\n')) out = out.replace(/^\n+/, '');
  return out;
}
