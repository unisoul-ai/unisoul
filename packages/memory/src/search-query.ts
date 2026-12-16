/**
 * Text search queries in the forgiving web-search style: words must all match,
 * "quoted phrases" match in order, `or` between words matches either, and a
 * leading `-` excludes a word. The same parsed form drives SQLite FTS5 and the
 * in-memory matcher, so both stores read a query the same way.
 */

export interface SearchTerm {
  /** Lower-cased word tokens. More than one means a phrase. */
  tokens: string[];
  negated: boolean;
}

/** Groups of terms: every group must match; within a group, any term may match. */
export interface ParsedSearchQuery {
  groups: SearchTerm[][];
  negated: SearchTerm[];
}

const WORD = /[\p{L}\p{N}]+/gu;

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(WORD) ?? []).filter((token) => token.length > 0);
}

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const raw: Array<{ text: string; phrase: boolean; negated: boolean }> = [];
  const pattern = /(-?)"([^"]*)"|(\S+)/g;
  for (const match of query.matchAll(pattern)) {
    if (match[2] !== undefined) {
      raw.push({ text: match[2], phrase: true, negated: match[1] === '-' });
    } else if (match[3] !== undefined) {
      const word = match[3];
      const negated = word.startsWith('-') && word.length > 1;
      raw.push({ text: negated ? word.slice(1) : word, phrase: false, negated });
    }
  }
  const groups: SearchTerm[][] = [];
  const negated: SearchTerm[] = [];
  let joinNext = false;
  for (const item of raw) {
    if (!item.phrase && !item.negated && item.text.toLowerCase() === 'or') {
      joinNext = groups.length > 0;
      continue;
    }
    const tokens = tokenize(item.text);
    if (tokens.length === 0) {
      continue;
    }
    const term: SearchTerm = { tokens, negated: item.negated };
    if (item.negated) {
      negated.push(term);
      joinNext = false;
      continue;
    }
    // A hyphenated word such as "foo-bar" outside quotes reads as the phrase "foo bar".
    if (joinNext) {
      groups[groups.length - 1]!.push(term);
    } else {
      groups.push([term]);
    }
    joinNext = false;
  }
  return { groups, negated };
}

function ftsTerm(term: SearchTerm): string {
  return `"${term.tokens.join(' ')}"`;
}

/** The FTS5 MATCH expression, or null when nothing searchable is left. */
export function toFts5Query(parsed: ParsedSearchQuery): string | null {
  if (parsed.groups.length === 0) {
    return null;
  }
  const positive = parsed.groups
    .map((group) =>
      group.length === 1 ? ftsTerm(group[0]!) : `(${group.map(ftsTerm).join(' OR ')})`,
    )
    .join(' AND ');
  const negative = parsed.negated.map((term) => ` NOT ${ftsTerm(term)}`).join('');
  return `${positive}${negative}`;
}

function countPhrase(haystack: string[], phrase: string[]): number {
  let count = 0;
  for (let index = 0; index + phrase.length <= haystack.length; index += 1) {
    if (phrase.every((token, offset) => haystack[index + offset] === token)) {
      count += 1;
    }
  }
  return count;
}

/** Title matches weigh more than body matches, like the SQLite ranking. */
export const TITLE_WEIGHT = 4;

/**
 * Score a title and body against a parsed query for the in-memory store.
 * Returns null when the record does not match. Higher is more relevant.
 */
export function scoreText(parsed: ParsedSearchQuery, title: string, body: string): number | null {
  if (parsed.groups.length === 0) {
    return null;
  }
  const titleTokens = tokenize(title);
  const bodyTokens = tokenize(body);
  const hits = (term: SearchTerm) =>
    TITLE_WEIGHT * countPhrase(titleTokens, term.tokens) + countPhrase(bodyTokens, term.tokens);
  for (const term of parsed.negated) {
    if (hits(term) > 0) {
      return null;
    }
  }
  let score = 0;
  for (const group of parsed.groups) {
    const groupScore = group.reduce((sum, term) => sum + hits(term), 0);
    if (groupScore === 0) {
      return null;
    }
    score += groupScore;
  }
  return score / (1 + Math.log(1 + titleTokens.length + bodyTokens.length));
}
