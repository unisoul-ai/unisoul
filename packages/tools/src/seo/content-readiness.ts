import { attr, countWords, elements, textOf } from './html.js';
import {
  mainContent,
  metaValues,
  parsePage,
  relTokens,
  tags,
  type ContentBlock,
  type PageContent,
} from './page.js';
import { sample, Scorecard, type Analysis } from './scorecard.js';
import { isIsoDate, jsonLdSignals } from './structured-data.js';

export interface ContentReadinessData {
  word_count: number;
  content_source: 'main' | 'article' | 'body';
  needs_javascript: boolean;
  intro: { text: string; words: number } | null;
  headings: number;
  question_headings: { text: string; answered: boolean }[];
  lists: number;
  tables: number;
  author: string | null;
  dates: string[];
}

const QUESTION_WORDS =
  /^(how|what|why|when|where|who|which|can|could|do|does|did|is|are|should|will|would)\s+\S+/i;

function isQuestion(text: string): boolean {
  return /[?？؟]\s*$/.test(text) || (QUESTION_WORDS.test(text) && countWords(text) >= 3);
}

/** The first real paragraph, as long as it comes before the first subheading. */
function findIntro(blocks: readonly ContentBlock[]): { text: string; words: number } | null {
  const h1 = blocks.findIndex((b) => b.kind === 'heading' && b.level === 1);
  for (const block of blocks.slice(h1 + 1)) {
    if (block.kind === 'heading') return null;
    if (block.kind !== 'paragraph') continue;
    const words = countWords(block.text);
    if (words >= 8) return { text: block.text, words };
  }
  return null;
}

/** How easily an answer engine can lift a clear, attributable answer from the page. */
export function analyzeContentReadiness(content: PageContent): Analysis<ContentReadinessData> {
  const page = parsePage(content);
  const card = new Scorecard();
  const main = mainContent(page);
  const { blocks } = main;
  const words = countWords(main.text);

  const scripts = tags(page, 'script').filter(
    (e) =>
      attr(e, 'src') !== undefined || /^(module|text\/javascript)?$/i.test(attr(e, 'type') ?? ''),
  );
  const emptyRoot = page.all.some(
    (e) =>
      ['root', 'app', '__next', '__nuxt', 'svelte', 'gatsby-focus-wrapper'].includes(
        attr(e, 'id') ?? '',
      ) && textOf(e, undefined, 200) === '',
  );
  const noscript = tags(page, 'noscript').some(
    (e) =>
      /javascript/i.test(e.childNodes.map((n) => ('value' in n ? n.value : '')).join('')) ||
      [...elements(e)].some((child) => /javascript/i.test(textOf(child))),
  );
  const needsJs = words < 50 && scripts.length > 0 && (emptyRoot || noscript || words < 10);
  card.check('readable_without_js', 'Readable without JavaScript', 25, [
    needsJs && {
      id: 'needs_javascript',
      severity: 'critical',
      loss: 1,
      cap: 25,
      title: 'The main content needs JavaScript',
      detail: `Only ${words} words are in the HTML the server sends. Most AI crawlers do not run JavaScript, so they see an almost empty page.`,
      fix: 'Render the content on the server, or generate static HTML for it.',
    },
  ]);

  card.check('word_count', 'Enough content', 12, [
    words < 300 && {
      id: 'thin_content',
      severity: words < 100 ? 'high' : 'medium',
      loss: words < 100 ? 1 : 0.5,
      title: `Only ${words} words of main content`,
      detail: 'Short pages rarely hold enough detail to be quoted as an answer.',
      fix: 'Cover the topic fully: the direct answer, how it works, examples and common questions.',
    },
  ]);

  const intro = findIntro(blocks);
  card.check('answer_first', 'Answer-first introduction', 15, [
    intro === null && {
      id: 'no_answer_first',
      severity: 'high',
      loss: 1,
      title: 'The page does not open with an answer',
      detail: 'There is no paragraph between the main heading and the first subheading.',
      fix: 'Start with 40 to 60 words that directly answer the main question of the page.',
    },
    intro !== null &&
      intro.words > 90 && {
        id: 'intro_too_long',
        severity: 'medium',
        loss: 0.5,
        title: `The opening paragraph has ${intro.words} words`,
        detail: 'Answer engines prefer a short passage they can quote whole.',
        fix: 'Put the answer in the first 40 to 60 words and move the rest below.',
        evidence: sample([intro.text]),
      },
    intro !== null &&
      intro.words < 15 && {
        id: 'intro_too_short',
        severity: 'low',
        loss: 0.3,
        title: 'The opening paragraph is very short',
        detail: `It has ${intro.words} words, which is little to quote.`,
        fix: 'Extend it to 40 to 60 words that answer the main question.',
        evidence: sample([intro.text]),
      },
  ]);

  const headings = blocks.filter((b) => b.kind === 'heading');
  const sub = headings.filter((b) => (b.level ?? 0) > 1);
  const questions = blocks.flatMap((block, i) => {
    // The introduction check covers the H1.
    if (block.kind !== 'heading' || block.level === 1 || !isQuestion(block.text)) return [];
    const next = blocks[i + 1];
    const answered =
      next !== undefined &&
      (next.kind === 'list' ||
        next.kind === 'table' ||
        (next.kind === 'paragraph' && countWords(next.text) >= 3 && countWords(next.text) <= 80));
    return [{ text: block.text, answered }];
  });
  card.check('question_headings', 'Question headings', 12, [
    questions.length < 2 && {
      id: 'few_question_headings',
      severity: 'medium',
      loss: questions.length === 0 ? 1 : 0.4,
      title:
        questions.length === 0 ? 'No headings are questions' : 'Only one heading is a question',
      detail:
        'People ask answer engines questions, and matching headings are easy to find and cite.',
      fix: 'Rewrite two or more subheadings as the questions your readers ask.',
    },
  ]);
  const unanswered = questions.filter((q) => !q.answered);
  if (questions.length === 0) {
    card.notApplicable('direct_answers', 'Direct answers under questions', 8);
  } else {
    card.check('direct_answers', 'Direct answers under questions', 8, [
      unanswered.length > 0 && {
        id: 'questions_without_direct_answer',
        severity: 'medium',
        loss: unanswered.length / questions.length,
        title: `${unanswered.length} of ${questions.length} question headings lack a direct answer`,
        detail: 'The text right after the heading is missing or longer than 80 words.',
        fix: 'Follow each question with a one-paragraph answer of up to 80 words, then add detail.',
        evidence: sample(unanswered.map((q) => q.text)),
      },
    ]);
  }

  card.check('sections', 'Clear sections', 7, [
    sub.length < Math.max(1, Math.floor(words / 400)) && {
      id: 'too_few_subheadings',
      severity: 'low',
      loss: sub.length === 0 ? 1 : 0.5,
      title: sub.length === 0 ? 'No subheadings' : 'Too few subheadings',
      detail: 'Long stretches of text are hard to split into passages that answer one question.',
      fix: 'Add a subheading about every 300 words.',
    },
  ]);

  const lists = blocks.filter((b) => b.kind === 'list').length;
  const tables = blocks.filter((b) => b.kind === 'table').length;
  card.check('lists_tables', 'Lists or tables', 7, [
    lists + tables === 0 && {
      id: 'no_lists_or_tables',
      severity: 'low',
      loss: 1,
      title: 'No lists or tables',
      detail: 'Steps, options and comparisons are easier to extract from a list or table.',
      fix: 'Turn steps into a numbered list and comparisons into a table.',
    },
  ]);

  const signals = jsonLdSignals(page);
  const dates = [
    ...signals.dates,
    ...['article:published_time', 'article:modified_time'].flatMap((n) => metaValues(page, n)),
    ...main.elements
      .filter((e) => e.tagName === 'time')
      .map((e) => attr(e, 'datetime')?.trim() || textOf(e)),
  ].filter(isIsoDate);
  card.check('dates', 'Published or updated date', 7, [
    dates.length === 0 && {
      id: 'no_date',
      severity: 'medium',
      loss: 1,
      title: 'No machine-readable date',
      detail: 'Answer engines favour content they can tell is current.',
      fix: 'Show the date in <time datetime="YYYY-MM-DD"> and add datePublished and dateModified to the JSON-LD.',
    },
  ]);

  const byline = page.all.find(
    (e) =>
      attr(e, 'itemprop') === 'author' ||
      (e.tagName === 'a' && relTokens(e).includes('author')) ||
      /(^|[\s_-])(byline|author)([\s_-]|$)/i.test(attr(e, 'class') ?? ''),
  );
  const author =
    [signals.author, metaValues(page, 'author')[0], byline && textOf(byline, undefined, 50)]
      .find((v) => v)
      ?.slice(0, 120) ?? null;
  card.check('author', 'Author', 7, [
    author === null && {
      id: 'no_author',
      severity: 'medium',
      loss: 1,
      title: 'No author',
      detail: 'A named author or organization makes the content easier to trust and attribute.',
      fix: 'Add a visible byline and an author in the JSON-LD.',
    },
  ]);

  return card.finish({
    word_count: words,
    content_source: main.source,
    needs_javascript: needsJs,
    intro: intro && { text: sample([intro.text])[0] ?? '', words: intro.words },
    headings: headings.length,
    question_headings: questions.slice(0, 50),
    lists,
    tables,
    author,
    dates: [...new Set(dates)].slice(0, 10),
  });
}
