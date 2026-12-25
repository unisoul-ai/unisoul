/**
 * Knowledge Hubs: the records a workspace added as entry points to what it
 * knows. This file holds the argument rules, the hub summary every server
 * returns (for example in a whoami result), and the workspace context document
 * served as the `unisoul://workspace/context` resource.
 */
import type { MemoryStore } from './store.js';
import {
  MEMORY_HUB_FILTERS,
  MEMORY_LIMITS,
  MemoryError,
  type MemoryHub,
  type MemoryHubFilter,
  type MemoryLinkView,
  type MemoryRecordType,
  type MemoryScope,
} from './types.js';

/** Write actions that add and remove a Knowledge Hub. */
export const ADD_COMPANY_HUB_ACTION = 'add_company_hub';
export const REMOVE_COMPANY_HUB_ACTION = 'remove_company_hub';

/** The MCP resource that lists a workspace's Knowledge Hubs. */
export const WORKSPACE_CONTEXT_URI = 'unisoul://workspace/context';
export const WORKSPACE_CONTEXT_MIME_TYPE = 'text/markdown';

/** Plain-text characters of a hub's body in its summary. */
export const KNOWLEDGE_HUB_EXCERPT_CHARS = 400;
/** Direct linked records listed per hub in its summary. */
export const KNOWLEDGE_HUB_LINKS_MAX = 15;

const HUB_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HUB_DISPLAY_ORDER_MAX = 1_000_000;

function fail(field: string, message: string): never {
  throw new MemoryError('validation_failed', message, { field });
}

export function normalizeHubSlug(value: unknown): string {
  if (typeof value !== 'string') {
    fail('slug', 'slug must be text.');
  }
  const slug = value.trim();
  if (!HUB_SLUG_PATTERN.test(slug) || slug.length > MEMORY_LIMITS.hubSlugMax) {
    fail(
      'slug',
      `slug must be lowercase letters and digits joined by single hyphens, at most ${MEMORY_LIMITS.hubSlugMax} characters (for example company).`,
    );
  }
  return slug;
}

export function normalizeHubDisplayOrder(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > HUB_DISPLAY_ORDER_MAX
  ) {
    fail(
      'display_order',
      `display_order must be a whole number from 0 to ${HUB_DISPLAY_ORDER_MAX}.`,
    );
  }
  return value;
}

/** The `hub` argument of search and the summary. Undefined means all records. */
export function normalizeHubFilter(value: unknown): MemoryHubFilter | undefined {
  if (value === undefined) return undefined;
  if (!(MEMORY_HUB_FILTERS as readonly unknown[]).includes(value)) {
    fail('hub', `hub must be one of: ${MEMORY_HUB_FILTERS.join(', ')}.`);
  }
  return value as MemoryHubFilter;
}

/**
 * Markdown as plain text on one line, cut to `max` characters at a word
 * boundary with an ellipsis. For previews, not for round-tripping.
 */
export function knowledgeHubExcerpt(body: string, max = KNOWLEDGE_HUB_EXCERPT_CHARS): string {
  const plain = body
    // Fenced code keeps its text and loses the fence lines.
    .replace(/^\s*(```|~~~).*$/gm, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*([-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*([-*_]\s*){3,}$/gm, ' ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)[*_](\S)/g, '$1$2')
    .replace(/(\S)[*_](?=\s|[.,;:!?)]|$)/g, '$1')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export interface KnowledgeHubLink {
  ref: string | null;
  type: MemoryRecordType;
  title: string;
}

/** One Knowledge Hub as servers return it. Snake_case, ready for a tool result. */
export interface KnowledgeHubSummary {
  /** `#12`, or `DEV-12` when the hub sits inside a project. */
  ref: string | null;
  id: string;
  title: string;
  slug?: string;
  /** The start of the body as plain text. */
  excerpt: string;
  /** Web link, or null when the store has no web base URL. */
  url: string | null;
  /** Records linked directly to the hub, archived ones left out. */
  links: KnowledgeHubLink[];
  /** Present (true) when the hub has more linked records than `links` lists. */
  links_truncated?: true;
}

export interface KnowledgeHubsSummary {
  /** Every Knowledge Hub, by display order then time added. */
  company_hubs: KnowledgeHubSummary[];
  /** The first hub, or null. For callers that read a single hub. */
  company_hub: KnowledgeHubSummary | null;
  /** How to add a hub. Only when there are none. */
  hint?: string;
}

export interface KnowledgeHubsOptions extends MemoryScope {
  /** The write tool's name in the hint. Defaults to `memory_write`. */
  writeTool?: string;
  excerptChars?: number;
  linksMax?: number;
}

/** The sentence that tells an Agent how to add the first hub. */
export function knowledgeHubsEmptyHint(writeTool = 'memory_write'): string {
  return `No Knowledge Hub is set for this workspace yet. Pick or create a note that describes the company, product or team, then call ${writeTool} with action=${ADD_COMPANY_HUB_ACTION} and its id.`;
}

function hubLinks(
  linksOut: readonly MemoryLinkView[],
  linksIn: readonly MemoryLinkView[],
  max: number,
): { links: KnowledgeHubLink[]; truncated: boolean } {
  const seen = new Set<string>();
  const links: KnowledgeHubLink[] = [];
  let total = 0;
  for (const link of [...linksOut, ...linksIn]) {
    if (link.other.archived || seen.has(link.other.id)) continue;
    seen.add(link.other.id);
    total += 1;
    if (links.length < max) {
      links.push({ ref: link.other.ref ?? null, type: link.other.type, title: link.other.title });
    }
  }
  return { links, truncated: total > links.length };
}

interface LoadedHub {
  hub: MemoryHub;
  body: string;
  summary: KnowledgeHubSummary;
}

async function loadHubs(store: MemoryStore, options: KnowledgeHubsOptions): Promise<LoadedHub[]> {
  const scope =
    options.workspaceId === undefined ? undefined : { workspaceId: options.workspaceId };
  const excerptChars = options.excerptChars ?? KNOWLEDGE_HUB_EXCERPT_CHARS;
  const linksMax = options.linksMax ?? KNOWLEDGE_HUB_LINKS_MAX;
  const out: LoadedHub[] = [];
  for (const entry of await store.listHubs({}, scope)) {
    const found = await store.getRecord(entry.record.id, scope);
    const { links, truncated } = hubLinks(found.linksOut, found.linksIn, linksMax);
    out.push({
      hub: entry.hub,
      body: found.record.body,
      summary: {
        ref: found.record.ref ?? null,
        id: found.record.id,
        title: found.record.title,
        ...(entry.hub.slug ? { slug: entry.hub.slug } : {}),
        excerpt: knowledgeHubExcerpt(found.record.body, excerptChars),
        url: found.record.url ?? null,
        links,
        ...(truncated ? { links_truncated: true as const } : {}),
      },
    });
  }
  return out;
}

/**
 * The workspace's Knowledge Hubs as a summary: `company_hubs` in display
 * order, `company_hub` (the first, or null) and a hint when there are none.
 * Titles, excerpts and linked record titles only; no actor ids.
 */
export async function listKnowledgeHubs(
  store: MemoryStore,
  options: KnowledgeHubsOptions = {},
): Promise<KnowledgeHubsSummary> {
  const hubs = (await loadHubs(store, options)).map((item) => item.summary);
  return {
    company_hubs: hubs,
    company_hub: hubs[0] ?? null,
    ...(hubs.length === 0 ? { hint: knowledgeHubsEmptyHint(options.writeTool) } : {}),
  };
}

export interface WorkspaceContextOptions extends KnowledgeHubsOptions {
  /** The read tool's name in the text. Defaults to `memory`. */
  readTool?: string;
}

function linkLines(summary: KnowledgeHubSummary): string[] {
  if (summary.links.length === 0) return [];
  return [
    '',
    'Linked records:',
    '',
    ...summary.links.map(
      (link) => `- ${link.ref ? `${link.ref} ` : ''}(${link.type}) ${link.title}`,
    ),
    ...(summary.links_truncated ? ['- (more linked records are not listed)'] : []),
  ];
}

/**
 * The workspace context document (Markdown): every Knowledge Hub with its
 * summary and linked records. With exactly one hub its full body is included;
 * with several, each has an excerpt and the read call for the rest. With none,
 * it explains how to add one.
 */
export async function workspaceContextMarkdown(
  store: MemoryStore,
  options: WorkspaceContextOptions = {},
): Promise<string> {
  const readTool = options.readTool ?? 'memory';
  const hubs = await loadHubs(store, options);
  const lines: string[] = ['# Workspace context', ''];
  if (hubs.length === 0) {
    lines.push(
      knowledgeHubsEmptyHint(options.writeTool),
      '',
      'A Knowledge Hub is the entry point to what this workspace knows: who the company is, what it sells and how it talks. Link it to projects, personas and docs with related_to links. A workspace can have several hubs.',
    );
    return `${lines.join('\n')}\n`;
  }
  const single = hubs.length === 1;
  lines.push(
    single
      ? 'This workspace has one Knowledge Hub. Read it before company, product or marketing work.'
      : `This workspace has ${hubs.length} Knowledge Hubs. Read the ones that fit before company, product or marketing work.`,
  );
  for (const { summary, body } of hubs) {
    const id = summary.ref ?? summary.id;
    lines.push('', `## ${summary.title}`, '');
    lines.push(
      [
        `Knowledge Hub ${id}`,
        ...(summary.slug ? [`slug ${summary.slug}`] : []),
        ...(summary.url ? [summary.url] : []),
      ].join(' · '),
    );
    if (single) {
      if (body.trim()) lines.push('', body.trim());
    } else {
      if (summary.excerpt) lines.push('', summary.excerpt);
      lines.push('', `Full text: ${readTool} action=get id=${id}`);
    }
    lines.push(...linkLines(summary));
  }
  return `${lines.join('\n')}\n`;
}
