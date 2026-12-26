/**
 * Knowledge Hubs: the records a workspace added as entry points to what it
 * knows. This file holds the argument rules, the hub summary every server
 * returns (for example in a whoami result), the active work listed with it, and
 * the workspace context document served as the `unisoul://workspace/context`
 * resource.
 */
import {
  WORKSPACE_CONTEXT_URI,
  workspaceHowTo,
  workspaceWriteBack,
  type AgentGuidanceOptions,
} from './agent-guidance.js';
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

export { WORKSPACE_CONTEXT_URI };
export const WORKSPACE_CONTEXT_MIME_TYPE = 'text/markdown';

/** Plain-text characters of a hub's body in its summary. */
export const KNOWLEDGE_HUB_EXCERPT_CHARS = 400;
/** Direct linked records listed per hub in its summary. */
export const KNOWLEDGE_HUB_LINKS_MAX = 15;
/** Active projects listed for orientation. */
export const ACTIVE_PROJECTS_MAX = 10;
/** Current sprints listed for orientation. */
export const CURRENT_SPRINTS_MAX = 5;
/** The most UTF-8 bytes the workspace context document takes. */
export const WORKSPACE_CONTEXT_MAX_BYTES = 6 * 1024;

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

export interface ActiveProjectSummary {
  ref: string | null;
  key: string | null;
  title: string;
  status: string;
}

export interface CurrentSprintSummary {
  id: string;
  name: string;
  slug: string;
  /** The sprint's project, or null for a workspace sprint. */
  project: { ref: string | null; key: string | null; title: string } | null;
  ends_on: string | null;
}

export interface ActiveWorkSummary {
  /** Projects with status active, newest-updated first, at most ACTIVE_PROJECTS_MAX. */
  active_projects: ActiveProjectSummary[];
  /** Active sprints, workspace sprints first, at most CURRENT_SPRINTS_MAX. */
  current_sprints: CurrentSprintSummary[];
}

/**
 * What the workspace is working on now, for a session's first read: active
 * projects, and active sprints of the workspace and of projects still open.
 */
export async function listActiveWork(
  store: MemoryStore,
  scope?: MemoryScope,
): Promise<ActiveWorkSummary> {
  const found = await store.search(
    { type: 'project', status: 'active', limit: ACTIVE_PROJECTS_MAX },
    scope,
  );
  const projects = new Map(found.items.map(({ record }) => [record.id, record]));
  // Workspace sprints, then sprints of the listed projects in their order, then the rest.
  const order = [null, ...projects.keys()];
  const rank = (projectId: string | null) => {
    const index = order.indexOf(projectId);
    return index === -1 ? order.length : index;
  };
  const sprints = (await store.listSprints(null, { scope: 'all', status: 'active' }, scope)).sort(
    (left, right) => rank(left.projectId) - rank(right.projectId),
  );
  const current: CurrentSprintSummary[] = [];
  for (const sprint of sprints) {
    if (current.length === CURRENT_SPRINTS_MAX) break;
    let project: CurrentSprintSummary['project'] = null;
    if (sprint.projectId) {
      const record =
        projects.get(sprint.projectId) ?? (await store.getRecord(sprint.projectId, scope)).record;
      if (record.archivedAt || record.status === 'done') continue;
      project = { ref: record.ref ?? null, key: record.key ?? null, title: record.title };
    }
    current.push({
      id: sprint.id,
      name: sprint.name,
      slug: sprint.slug,
      project,
      ends_on: sprint.endsOn,
    });
  }
  return {
    active_projects: [...projects.values()].map((record) => ({
      ref: record.ref ?? null,
      key: record.key ?? null,
      title: record.title,
      status: record.status,
    })),
    current_sprints: current,
  };
}

/**
 * True when one of these records is a Knowledge page (not a project or task) with no link to any
 * Knowledge Hub, in a workspace that has hubs. Hubs themselves do not count.
 */
export async function hasUnlinkedKnowledge(
  store: MemoryStore,
  records: ReadonlyArray<{ id: string; type: MemoryRecordType }>,
  scope?: MemoryScope,
): Promise<boolean> {
  const knowledge = records.filter(({ type }) => type !== 'project' && type !== 'task');
  if (knowledge.length === 0) return false;
  const hubs = new Set((await store.listHubs({}, scope)).map((entry) => entry.record.id));
  if (hubs.size === 0) return false;
  for (const { id } of knowledge) {
    if (hubs.has(id)) continue;
    const { record, linksOut, linksIn } = await store.getRecord(id, scope);
    if (record.archivedAt) continue;
    if (![...linksOut, ...linksIn].some((link) => hubs.has(link.other.id))) return true;
  }
  return false;
}

export interface WorkspaceContextOptions
  extends KnowledgeHubsOptions, Omit<AgentGuidanceOptions, 'writeTool'> {
  /** The most UTF-8 bytes to return. Defaults to WORKSPACE_CONTEXT_MAX_BYTES. */
  maxBytes?: number;
}

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;

/** The start of `text` in at most `max` UTF-8 bytes, cut at a line or word where it can. */
function cutToBytes(text: string, max: number): string {
  if (byteLength(text) <= max) return text;
  let used = 0;
  let cut = '';
  for (const char of text) {
    used += byteLength(char);
    if (used > max) break;
    cut += char;
  }
  for (const separator of ['\n', ' ']) {
    const index = cut.lastIndexOf(separator);
    if (index > cut.length * 0.6) return cut.slice(0, index).trimEnd();
  }
  return cut.trimEnd();
}

/** A title on one line in about `max` UTF-8 bytes. */
function shortTitle(title: string, max = 100): string {
  const line = title.replace(/\s+/g, ' ').trim();
  const cut = cutToBytes(line, max);
  return cut === line ? line : `${cut}…`;
}

/** The start of a Markdown body in at most `max` bytes, with an open code fence closed. */
function cutBody(body: string, max: number): string {
  // Room for the ellipsis (3 bytes), and a newline and closing fence (4).
  const cut = cutToBytes(body, Math.max(0, max - 7));
  if (!cut) return '';
  let open: string | null = null;
  for (const [, fence] of cut.matchAll(/^ {0,3}(```|~~~)/gm)) {
    if (open === null) open = fence!;
    else if (open === fence) open = null;
  }
  return `${cut}…${open ? `\n${open}` : ''}`;
}

function linkLines(summary: KnowledgeHubSummary, max: number): string[] {
  if (summary.links.length === 0 || max === 0) return [];
  const links = summary.links.slice(0, max);
  return [
    '',
    'Linked records:',
    '',
    ...links.map((link) => `- ${link.ref ? `${link.ref} ` : ''}(${link.type}) ${link.title}`),
    ...(summary.links_truncated || links.length < summary.links.length
      ? ['- (more linked records are not listed)']
      : []),
  ];
}

function hubHeading(summary: KnowledgeHubSummary): string[] {
  return [
    '',
    `### ${summary.title}`,
    '',
    [
      `Knowledge Hub ${summary.ref ?? summary.id}`,
      ...(summary.slug ? [`slug ${summary.slug}`] : []),
      ...(summary.url ? [summary.url] : []),
    ].join(' · '),
  ];
}

const fullTextLine = (readTool: string, summary: KnowledgeHubSummary): string =>
  `Full text: ${readTool} action=get id=${summary.ref ?? summary.id}`;

/** One hub with its full body, or as much of it as fits. */
function singleHubLines(loaded: LoadedHub, readTool: string, budget: number): string[] {
  const { summary } = loaded;
  const body = loaded.body.trim();
  const render = (part: string, links: number, cut: boolean) => [
    ...hubHeading(summary),
    ...(part ? ['', part] : []),
    ...(cut ? ['', fullTextLine(readTool, summary)] : []),
    ...linkLines(summary, links),
  ];
  const full = render(body, summary.links.length, false);
  if (byteLength(full.join('\n')) <= budget) return full;
  // Too long: keep a few links and give the rest of the room to the body.
  for (const links of [5, 0]) {
    const room = budget - byteLength(render('', links, true).join('\n')) - 2;
    if (room >= Math.min(400, byteLength(body) + 7)) {
      return render(cutBody(body, room), links, true);
    }
  }
  return severalHubLines([loaded], readTool, budget);
}

/** Several hubs as excerpts, with less of each until they all fit. */
function severalHubLines(hubs: readonly LoadedHub[], readTool: string, budget: number): string[] {
  const render = ({ summary, body }: LoadedHub, excerptChars: number, links: number) => {
    const excerpt =
      excerptChars < summary.excerpt.length
        ? knowledgeHubExcerpt(body, excerptChars)
        : summary.excerpt;
    return [
      ...hubHeading(summary),
      ...(excerpt ? ['', excerpt] : []),
      '',
      fullTextLine(readTool, summary),
      ...linkLines(summary, links),
    ];
  };
  const levels: ReadonlyArray<[excerptChars: number, links: number]> = [
    [Infinity, Infinity],
    [Infinity, 5],
    [200, 3],
    [120, 0],
  ];
  for (const [excerptChars, links] of levels) {
    const lines = hubs.flatMap((hub) => render(hub, excerptChars, links));
    if (byteLength(lines.join('\n')) <= budget) return lines;
  }
  // Too many even for short excerpts: one line each, as many as fit.
  const more = (count: number) =>
    `- (${count} more Knowledge Hubs: ${readTool} action=hubs lists them all)`;
  const lines = [''];
  let used = byteLength(more(hubs.length)) + 2;
  for (const [index, { summary }] of hubs.entries()) {
    const line = `- ${summary.ref ?? summary.id} ${shortTitle(summary.title)}`;
    used += byteLength(line) + 1;
    if (used > budget) {
      lines.push(more(hubs.length - index));
      break;
    }
    lines.push(line);
  }
  return lines;
}

function activeWorkLines(work: ActiveWorkSummary): string[] {
  const lines = ['', '## Active work', ''];
  if (work.active_projects.length === 0 && work.current_sprints.length === 0) {
    return [...lines, 'No active projects or sprints.'];
  }
  if (work.active_projects.length > 0) {
    lines.push(
      'Active projects:',
      '',
      ...work.active_projects.map(({ ref, key, title, status }) => {
        const label = [key, ref].filter(Boolean).join(' ');
        return `- ${label ? `${label} ` : ''}${shortTitle(title)} (${status})`;
      }),
    );
  }
  if (work.current_sprints.length > 0) {
    lines.push(
      ...(work.active_projects.length > 0 ? [''] : []),
      'Current sprints:',
      '',
      ...work.current_sprints.map(
        ({ name, project }) =>
          `- ${shortTitle(name)} (${project ? (project.key ?? shortTitle(project.title, 40)) : 'workspace'})`,
      ),
    );
  }
  return lines;
}

/**
 * The workspace context document (Markdown), for an Agent's first read: how to
 * use the workspace, every Knowledge Hub, the active work and what to write
 * back. With exactly one hub its full body is included when it fits; with
 * several, each has an excerpt and the read call for the rest. With none, it
 * explains how to add one. Hub text is shortened to keep the document inside
 * `maxBytes`; the other sections are always whole.
 */
export async function workspaceContextMarkdown(
  store: MemoryStore,
  options: WorkspaceContextOptions = {},
): Promise<string> {
  const readTool = options.readTool ?? 'memory';
  const scope =
    options.workspaceId === undefined ? undefined : { workspaceId: options.workspaceId };
  const hubs = await loadHubs(store, options);
  const before = [
    '# Workspace context',
    '',
    '## How to use this workspace',
    '',
    ...workspaceHowTo(options).map((line) => `- ${line}`),
    '',
    '## Knowledge Hubs',
    '',
  ];
  if (hubs.length === 0) {
    before.push(
      knowledgeHubsEmptyHint(options.writeTool),
      '',
      'A Knowledge Hub is the entry point to what this workspace knows: who the company is, what it sells and how it talks. Link it to projects, personas and docs with related_to links. A workspace can have several hubs.',
    );
  } else {
    before.push(
      hubs.length === 1
        ? 'This workspace has one Knowledge Hub. Read it before company, product or marketing work.'
        : `This workspace has ${hubs.length} Knowledge Hubs. Read the ones that fit before company, product or marketing work.`,
    );
  }
  const after = [
    ...activeWorkLines(await listActiveWork(store, scope)),
    '',
    '## Write back',
    '',
    ...workspaceWriteBack(options).map((line) => `- ${line}`),
  ];
  const max = options.maxBytes ?? WORKSPACE_CONTEXT_MAX_BYTES;
  // One newline joins the hub lines on, and one ends the document.
  const budget = max - byteLength([...before, ...after].join('\n')) - 2;
  const hubLines =
    hubs.length === 0
      ? []
      : hubs.length === 1
        ? singleHubLines(hubs[0]!, readTool, budget)
        : severalHubLines(hubs, readTool, budget);
  return `${[...before, ...hubLines, ...after].join('\n')}\n`;
}
