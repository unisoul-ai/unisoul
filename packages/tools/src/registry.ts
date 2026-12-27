import { ToolNotFoundError } from './errors.js';
import { SEO_TOOL_DEFINITIONS } from './seo/definitions.js';
import type { ToolDefinition, ToolInspectResult, ToolSearchResult } from './types.js';

export interface ToolRegistry {
  list(): readonly ToolDefinition[];
  get(id: string): ToolDefinition | undefined;
}

/** A registry over any definitions, including ones for tools that only run elsewhere. */
export function createToolRegistry(definitions: Iterable<ToolDefinition>): ToolRegistry {
  const byId = new Map<string, ToolDefinition>();
  for (const definition of definitions) {
    if (byId.has(definition.id)) throw new Error(`Duplicate tool id "${definition.id}".`);
    byId.set(definition.id, definition);
  }
  const all = Object.freeze([...byId.values()]);
  return { list: () => all, get: (id) => byId.get(id) };
}

/** The tools that ship with this package. */
export const localToolRegistry: ToolRegistry = createToolRegistry(SEO_TOOL_DEFINITIONS);

export interface SearchToolsOptions {
  category?: string;
  /** Keep tools that have every one of these tags. */
  tags?: readonly string[];
  pricing?: 'free' | 'paid';
  local?: boolean;
  limit?: number;
  registry?: ToolRegistry;
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Best match of one query word in one field: whole word 1, prefix 0.6, otherwise 0. */
function wordMatch(term: string, field: readonly string[]): number {
  let best = 0;
  for (const word of field) {
    if (word === term) return 1;
    if (term.length >= 3 && word.startsWith(term)) best = 0.6;
  }
  return best;
}

function relevance(tool: ToolDefinition, terms: readonly string[]): number {
  const fields: [string[], number][] = [
    [words(tool.id), 5],
    [words(tool.name), 5],
    [tool.tags.flatMap(words), 4],
    [words(tool.category), 3],
    [words(tool.summary), 2],
    [words(tool.description), 1],
  ];
  let total = 0;
  for (const term of terms) {
    for (const [field, weight] of fields) total += wordMatch(term, field) * weight;
  }
  return Math.round(total * 10) / 10;
}

/** Finds tools by words in their id, name, tags and text. An empty query lists everything. */
export function searchTools(query = '', options: SearchToolsOptions = {}): ToolSearchResult[] {
  const terms = [...new Set(words(query))];
  const hasQuery = query.trim() !== '';
  return (options.registry ?? localToolRegistry)
    .list()
    .filter(
      (tool) =>
        (options.category === undefined || tool.category === options.category) &&
        (options.pricing === undefined || tool.pricing.kind === options.pricing) &&
        (options.local === undefined || tool.local === options.local) &&
        (options.tags ?? []).every((tag) => tool.tags.includes(tag)),
    )
    .map((tool) => ({ tool, relevance: relevance(tool, terms) }))
    .filter((entry) => !hasQuery || entry.relevance > 0)
    .sort((a, b) => b.relevance - a.relevance)
    .slice(0, options.limit ?? 20)
    .map(({ tool, relevance: score }) => ({
      id: tool.id,
      name: tool.name,
      summary: tool.summary,
      category: tool.category,
      tags: tool.tags,
      version: tool.version,
      pricing: tool.pricing,
      local: tool.local,
      relevance: score,
    }));
}

/** The full definition of one tool. Throws `ToolNotFoundError` for an unknown id. */
export function inspectTool(
  id: string,
  options: { registry?: ToolRegistry } = {},
): ToolInspectResult {
  const tool = (options.registry ?? localToolRegistry).get(id);
  if (!tool) throw new ToolNotFoundError(id);
  return { tool };
}
