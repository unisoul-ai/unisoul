/**
 * `[[Wikilinks]]` in record bodies: finding them, and telling which record one
 * names. Pure; the engine loads the records and keeps the `mentions` links.
 */
import type { MemoryRecord, MemoryUnresolvedReason } from './types.js';
import { looksLikeMemoryRef, memoryNameKey, parseMemoryRecordRef } from './validate.js';

export interface Wikilink {
  /** The text before any `|`, trimmed. */
  target: string;
  /** The text after `|`, or null. */
  label: string | null;
  /** The body line it is on, from 1. */
  line: number;
  /** Where on that line it starts, from 0. */
  column: number;
}

const WIKILINK = /(\\?)\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/g;
/** An opening code fence, also inside a quote or a list item. */
const FENCE = /^\s*(?:(?:>|[-*+]|\d{1,9}[.)])\s*)*(`{3,}|~{3,})(.*)$/;

const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

/** `text` with the inline code spans of one paragraph blanked out. */
function blankInlineCode(text: string): string {
  const runs = [...text.matchAll(/`+/g)];
  let out = '';
  let from = 0;
  for (let index = 0; index < runs.length; index += 1) {
    const open = runs[index]!;
    let close = index + 1;
    while (close < runs.length && runs[close]![0].length !== open[0].length) close += 1;
    if (close === runs.length) continue;
    const end = runs[close]!.index + open[0].length;
    out += text.slice(from, open.index) + blank(text.slice(open.index, end));
    from = end;
    index = close;
  }
  return out + text.slice(from);
}

/** The body with fenced and inline code replaced by spaces, so positions stay the same. */
function blankCode(body: string): string {
  const out: string[] = [];
  let paragraph: string[] = [];
  let fence: string | null = null;
  const endParagraph = () => {
    if (paragraph.length > 0) out.push(blankInlineCode(paragraph.join('\n')));
    paragraph = [];
  };
  for (const line of body.split('\n')) {
    if (fence !== null) {
      const close = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = null;
      out.push(blank(line));
      continue;
    }
    const open = FENCE.exec(line);
    // A backtick fence cannot have a backtick after it: that is inline code.
    if (open && !(open[1]!.startsWith('`') && open[2]!.includes('`'))) {
      endParagraph();
      fence = open[1]!;
      out.push(blank(line));
    } else if (line.trim() === '') {
      endParagraph();
      out.push(line);
    } else {
      paragraph.push(line);
    }
  }
  endParagraph();
  return out.join('\n');
}

/** Every wikilink in a Markdown body, in order, code left out. `\[[x]]` is not a link. */
export function parseWikilinks(body: string): Wikilink[] {
  if (!body.includes('[[')) return [];
  const out: Wikilink[] = [];
  for (const [index, line] of blankCode(body).split('\n').entries()) {
    for (const match of line.matchAll(WIKILINK)) {
      if (match[1]) continue;
      const labelled = match[3] !== undefined;
      // Inside a table the separator is written `\|`.
      const target = (labelled ? match[2]!.replace(/\\$/, '') : match[2]!).trim();
      if (!target) continue;
      out.push({
        target,
        label: match[3]?.trim() || null,
        line: index + 1,
        column: match.index,
      });
    }
  }
  return out;
}

/** The first wikilink of each distinct target. */
export function distinctWikilinks(links: readonly Wikilink[]): Wikilink[] {
  const seen = new Map<string, Wikilink>();
  for (const link of links) {
    const key = memoryNameKey(link.target);
    if (!seen.has(key)) seen.set(key, link);
  }
  return [...seen.values()];
}

/** A target that can only be a ref or an id, never a title. */
export type WikilinkRef = { id: string } | { number: number; key: string | null };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The ref a target is written as (`#12`, `DEV-12` or a uuid), or null for a name. */
export function wikilinkRef(target: string): WikilinkRef | null {
  if (!UUID.test(target) && !looksLikeMemoryRef(target)) return null;
  try {
    const ref = parseMemoryRecordRef(target, 'wikilink');
    return 'projectKey' in ref ? null : ref;
  } catch {
    return null;
  }
}

/** Every name a record answers to, as compared. */
export function memoryRecordNames(record: Pick<MemoryRecord, 'title' | 'aliases'>): string[] {
  return [...new Set([record.title, ...(record.aliases ?? [])].map(memoryNameKey))];
}

/** The one record in `matches` a name means: a live one before archived ones. */
function pick(matches: readonly MemoryRecord[]): MemoryRecord | 'ambiguous' | null {
  const live = matches.filter((record) => record.archivedAt === null);
  const from = live.length > 0 ? live : matches;
  return from.length > 1 ? 'ambiguous' : (from[0] ?? null);
}

/** Records by name, for resolving wikilinks. */
export class WikilinkNames {
  private readonly titles = new Map<string, MemoryRecord[]>();
  private readonly aliases = new Map<string, MemoryRecord[]>();

  constructor(records: readonly MemoryRecord[]) {
    const add = (map: Map<string, MemoryRecord[]>, key: string, record: MemoryRecord) => {
      const list = map.get(key);
      if (list) list.push(record);
      else map.set(key, [record]);
    };
    for (const record of records) {
      add(this.titles, memoryNameKey(record.title), record);
      for (const key of new Set((record.aliases ?? []).map(memoryNameKey))) {
        add(this.aliases, key, record);
      }
    }
  }

  /**
   * The record a name means to the record `fromId`: by title, else by alias.
   * Another record comes before the record itself, so a page can link to its
   * namesake.
   */
  resolve(target: string, fromId: string): MemoryRecord | MemoryUnresolvedReason {
    const key = memoryNameKey(target);
    for (const map of [this.titles, this.aliases]) {
      const matches = map.get(key) ?? [];
      const others = matches.filter((record) => record.id !== fromId);
      const found = pick(others.length > 0 ? others : matches);
      if (found) return found;
    }
    return 'missing';
  }
}

export const WIKILINK_LINE_CHARS = 280;

/** Where a body first names `record`, with that line as text, or null. */
export function findMention(
  body: string,
  record: Pick<MemoryRecord, 'id' | 'number' | 'title' | 'aliases'>,
): { line: number; text: string } | null {
  const names = new Set(memoryRecordNames(record));
  const found = parseWikilinks(body).find(({ target }) => {
    const ref = wikilinkRef(target);
    if (ref && ('id' in ref ? ref.id === record.id : ref.number === record.number)) return true;
    return names.has(memoryNameKey(target));
  });
  if (!found) return null;
  const line = body.split('\n')[found.line - 1]!;
  if (line.trim().length <= WIKILINK_LINE_CHARS) return { line: found.line, text: line.trim() };
  // A long paragraph on one line: the part around the link.
  const start = Math.max(0, found.column - 80);
  const part = line.slice(start, start + WIKILINK_LINE_CHARS);
  return {
    line: found.line,
    text: `${start > 0 ? '…' : ''}${part.trim()}${start + part.length < line.length ? '…' : ''}`,
  };
}
