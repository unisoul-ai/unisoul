/**
 * The topic index of one Knowledge Hub: the Knowledge pages linked to it,
 * grouped by type and by tag, as data, as a tool payload and as an `index.md`.
 * The engine finds the pages; everything here is pure.
 */
import { knowledgeHubExcerpt } from './hubs.js';
import {
  MEMORY_RECORD_TYPES,
  type MemoryHub,
  type MemoryHubIndex,
  type MemoryHubIndexEntry,
  type MemoryHubIndexLinkCounts,
  type MemoryHubIndexTopic,
  type MemoryRecord,
} from './types.js';
import { hubView } from './views.js';

/** Plain-text characters of a page's body in its index entry. */
export const HUB_INDEX_EXCERPT_CHARS = 200;
/** The most pages one index lists, most recently updated first. Totals still count every page. */
export const HUB_INDEX_PAGES_MAX = 500;

/** A linked Knowledge page as the engine hands it over. */
export interface HubIndexPage {
  /** Presented: with its ref and, when configured, its url. */
  record: MemoryRecord;
  isCompanyHub: boolean;
  links: MemoryHubIndexLinkCounts;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function byTitle(left: MemoryHubIndexEntry, right: MemoryHubIndexEntry): number {
  return (
    compareText(left.title.toLowerCase(), right.title.toLowerCase()) ||
    compareText(left.id, right.id)
  );
}

function entryOf({ record, isCompanyHub, links }: HubIndexPage): MemoryHubIndexEntry {
  return {
    id: record.id,
    ref: record.ref ?? null,
    type: record.type,
    title: record.title,
    status: record.status,
    tags: [...record.tags],
    excerpt: knowledgeHubExcerpt(record.body, HUB_INDEX_EXCERPT_CHARS),
    url: record.url ?? null,
    updatedAt: record.updatedAt,
    archived: record.archivedAt !== null,
    isCompanyHub,
    links,
  };
}

/** Group a hub's pages. `otherLinked` is the number of linked records in the project space. */
export function buildHubIndex(input: {
  hub: MemoryHub;
  record: MemoryRecord;
  links: MemoryHubIndexLinkCounts;
  pages: readonly HubIndexPage[];
  otherLinked: number;
  /** Defaults to HUB_INDEX_PAGES_MAX. */
  max?: number;
}): MemoryHubIndex {
  const newest = [...input.pages].sort(
    (left, right) =>
      right.record.updatedAt.getTime() - left.record.updatedAt.getTime() ||
      compareText(left.record.id, right.record.id),
  );
  const listed = newest
    .slice(0, input.max ?? HUB_INDEX_PAGES_MAX)
    .map(entryOf)
    .sort(byTitle);

  // Counts cover every page, also the ones past the cap.
  const topicCounts = new Map<string | null, number>();
  for (const { record } of newest) {
    for (const topic of record.tags.length > 0 ? record.tags : [null]) {
      topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1);
    }
  }
  const byTopic: MemoryHubIndexTopic[] = [...topicCounts]
    .sort(([left], [right]) => (left === null ? 1 : right === null ? -1 : compareText(left, right)))
    .map(([topic, count]) => ({
      topic,
      count,
      pages: listed.filter((page) =>
        topic === null ? page.tags.length === 0 : page.tags.includes(topic),
      ),
    }));

  return {
    hub: input.hub,
    record: input.record,
    links: input.links,
    totals: {
      pages: newest.length,
      topics: byTopic.filter(({ topic }) => topic !== null).length,
      untagged: topicCounts.get(null) ?? 0,
      otherLinked: input.otherLinked,
    },
    byType: MEMORY_RECORD_TYPES.map((type) => ({
      type,
      count: newest.filter(({ record }) => record.type === type).length,
      pages: listed.filter((page) => page.type === type),
    })).filter(({ count }) => count > 0),
    byTopic,
    updatedAt: newest[0]?.record.updatedAt ?? null,
    truncated: listed.length < newest.length,
  };
}

function entryView(page: MemoryHubIndexEntry): Record<string, unknown> {
  return {
    id: page.id,
    ref: page.ref,
    type: page.type,
    title: page.title,
    status: page.status,
    tags: page.tags,
    excerpt: page.excerpt,
    url: page.url,
    updated_at: page.updatedAt.toISOString(),
    archived: page.archived,
    is_company_hub: page.isCompanyHub,
    links: page.links,
  };
}

/**
 * The index as a tool payload (snake_case). Each page appears once in full,
 * under its type; topics list pages by id, ref, type and title, so a page with
 * several tags is not repeated in full.
 */
export function hubIndexView(
  index: MemoryHubIndex,
  options: { markdown?: boolean } = {},
): Record<string, unknown> {
  const { record } = index;
  return {
    hub: {
      id: record.id,
      ref: record.ref ?? null,
      type: record.type,
      title: record.title,
      slug: index.hub.slug,
      excerpt: knowledgeHubExcerpt(record.body),
      url: record.url ?? null,
      updated_at: record.updatedAt.toISOString(),
      archived: record.archivedAt !== null,
      links: index.links,
      company_hub: hubView(index.hub),
    },
    totals: {
      pages: index.totals.pages,
      topics: index.totals.topics,
      untagged: index.totals.untagged,
      other_linked: index.totals.otherLinked,
    },
    by_type: index.byType.map(({ type, count, pages }) => ({
      type,
      count,
      pages: pages.map(entryView),
    })),
    by_topic: index.byTopic.map(({ topic, count, pages }) => ({
      topic,
      count,
      pages: pages.map(({ id, ref, type, title }) => ({ id, ref, type, title })),
    })),
    updated_at: index.updatedAt?.toISOString() ?? null,
    truncated: index.truncated,
    ...(options.markdown ? { markdown: hubIndexMarkdown(index) } : {}),
  };
}

const TYPE_HEADINGS = {
  project: 'Projects',
  task: 'Tasks',
  note: 'Notes',
  decision: 'Decisions',
  person: 'People',
  concept: 'Concepts',
  source: 'Sources',
} as const;

/** Stored text on one line, with the characters Markdown or HTML would act on escaped. */
function inline(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>~]/g, '\\$&');
}

function pageLink(page: MemoryHubIndexEntry): string {
  const title = inline(page.title);
  const link = page.url ? `[${title}](${page.url})` : title;
  return `${link}${page.ref ? ` (${inline(page.ref)})` : ''}${page.archived ? ' (archived)' : ''}`;
}

/** The index as an `index.md`: pages by type with excerpts, then the same pages by topic. */
export function hubIndexMarkdown(index: MemoryHubIndex): string {
  const { totals } = index;
  const count = (value: number, one: string) => `${value} ${one}${value === 1 ? '' : 's'}`;
  const lines = [
    `# ${inline(index.record.title)}`,
    '',
    [
      count(totals.pages, 'page'),
      count(totals.topics, 'topic'),
      ...(index.updatedAt ? [`updated ${index.updatedAt.toISOString().slice(0, 10)}`] : []),
    ].join(' · '),
  ];
  if (totals.pages === 0) {
    lines.push('', 'No Knowledge pages are linked to this hub yet.');
  }
  if (index.truncated) {
    lines.push('', 'Only the most recently updated pages are listed.');
  }
  for (const { type, count: pages, pages: listed } of index.byType) {
    lines.push('', `## ${TYPE_HEADINGS[type]} (${pages})`, '');
    for (const page of listed) {
      lines.push(`- ${pageLink(page)}${page.excerpt ? `: ${inline(page.excerpt)}` : ''}`);
    }
  }
  if (totals.topics > 0) {
    lines.push('', '## Topics');
    for (const { topic, count: pages, pages: listed } of index.byTopic) {
      lines.push('', `### ${topic === null ? 'Untagged' : inline(topic)} (${pages})`, '');
      lines.push(...listed.map((page) => `- ${pageLink(page)}`));
    }
  }
  return `${lines.join('\n')}\n`;
}
