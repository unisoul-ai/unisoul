/**
 * Graph reads: the link labels, checks on the arguments, the walk from one
 * record outwards, and the tool payloads. Nothing here touches storage; the
 * engine hands the walk a way to load records.
 */
import {
  MEMORY_GRAPH_LIMITS,
  MEMORY_LINK_TYPES,
  MEMORY_RECORD_TYPES,
  MemoryError,
  type MemoryBacklinks,
  type MemoryGraph,
  type MemoryGraphEdge,
  type MemoryGraphNode,
  type MemoryGraphRecord,
  type MemoryLink,
  type MemoryLinkLabel,
  type MemoryLinkType,
  type MemoryPath,
  type MemoryRecord,
  type MemoryRecordType,
} from './types.js';

export const MEMORY_LINK_OUT_LABELS: Readonly<Record<MemoryLinkType, MemoryLinkLabel>> = {
  contains: 'contains',
  depends_on: 'depends on',
  related_to: 'related',
  references: 'references',
  supersedes: 'supersedes',
  mentions: 'mentions',
};
export const MEMORY_LINK_IN_LABELS: Readonly<Record<MemoryLinkType, MemoryLinkLabel>> = {
  contains: 'part of',
  depends_on: 'blocks',
  related_to: 'related',
  references: 'referenced by',
  supersedes: 'superseded by',
  mentions: 'mentioned by',
};

function oneOf<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
): ReadonlySet<T> | null {
  if (value === undefined || value === null) return null;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((item) => (allowed as readonly unknown[]).includes(item))
  ) {
    throw new MemoryError(
      'validation_failed',
      `${field} must list one or more of: ${allowed.join(', ')}.`,
      { field },
    );
  }
  return new Set(value as T[]);
}

/** A `link_types` filter as a set, or null for every type. */
export function normalizeLinkTypes(value: unknown): ReadonlySet<MemoryLinkType> | null {
  return oneOf(value, 'link_types', MEMORY_LINK_TYPES);
}

/** A `types` filter as a set, or null for every type. */
export function normalizeRecordTypes(value: unknown): ReadonlySet<MemoryRecordType> | null {
  return oneOf(value, 'types', MEMORY_RECORD_TYPES);
}

/** A depth from 1 to `max`. A larger one is refused, so a caller never mistakes it for the whole. */
export function normalizeGraphDepth(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new MemoryError('validation_failed', `depth must be a whole number from 1 to ${max}.`, {
      field: 'depth',
    });
  }
  return value;
}

export interface GraphStep {
  record: MemoryRecord;
  depth: number;
  /** How the walk got here. null for the start. */
  via: { link: MemoryLink; fromId: string } | null;
}

/**
 * Walk outwards from `start`, breadth first, following links either way. A
 * record `accept` refuses is neither returned nor passed through.
 */
export async function walkGraph(input: {
  start: MemoryRecord;
  links: readonly MemoryLink[];
  depth: number;
  limit: number;
  accept: (record: MemoryRecord) => boolean;
  /** Loads records by id; ids it leaves out are skipped. */
  load: (ids: readonly string[]) => Promise<ReadonlyMap<string, MemoryRecord>>;
  /** Stop once this record is reached. */
  untilId?: string;
}): Promise<{ steps: Map<string, GraphStep>; truncated: boolean }> {
  const ends = new Map<string, MemoryLink[]>();
  for (const link of input.links) {
    for (const id of [link.fromId, link.toId]) {
      const list = ends.get(id);
      if (list) list.push(link);
      else ends.set(id, [link]);
    }
  }
  const steps = new Map<string, GraphStep>([
    [input.start.id, { record: input.start, depth: 0, via: null }],
  ]);
  let frontier = [input.start.id];
  let truncated = false;
  for (let depth = 1; depth <= input.depth && frontier.length > 0 && !truncated; depth += 1) {
    const reached = new Map<string, NonNullable<GraphStep['via']>>();
    for (const fromId of frontier) {
      for (const link of ends.get(fromId) ?? []) {
        const otherId = link.fromId === fromId ? link.toId : link.fromId;
        if (!steps.has(otherId) && !reached.has(otherId)) reached.set(otherId, { link, fromId });
      }
    }
    const records = await input.load([...reached.keys()]);
    frontier = [];
    for (const [id, via] of reached) {
      const record = records.get(id);
      if (!record || !input.accept(record)) continue;
      if (steps.size >= input.limit) {
        truncated = true;
        break;
      }
      steps.set(id, { record, depth, via });
      frontier.push(id);
    }
    if (input.untilId !== undefined && steps.has(input.untilId)) break;
  }
  return { steps, truncated };
}

export function graphEdge(link: MemoryLink): MemoryGraphEdge {
  return {
    id: link.id,
    from: link.fromId,
    to: link.toId,
    linkType: link.linkType,
    reason: link.reason,
    removed: link.removedAt !== null,
  };
}

/** The links between the records a walk found. */
export function graphEdges(
  links: readonly MemoryLink[],
  ids: { has(id: string): boolean },
): { edges: MemoryGraphEdge[]; truncated: boolean } {
  const between = links.filter((link) => ids.has(link.fromId) && ids.has(link.toId));
  return {
    edges: between.slice(0, MEMORY_GRAPH_LIMITS.edgesMax).map(graphEdge),
    truncated: between.length > MEMORY_GRAPH_LIMITS.edgesMax,
  };
}

// ------------------------------------------------------------------- views

export function memoryGraphRecordView(record: MemoryGraphRecord): Record<string, unknown> {
  return {
    id: record.id,
    ref: record.ref,
    type: record.type,
    title: record.title,
    status: record.status,
    archived: record.archived,
    is_company_hub: record.isCompanyHub,
    space: record.space,
    url: record.url,
  };
}

const nodeView = (node: MemoryGraphNode): Record<string, unknown> => ({
  ...memoryGraphRecordView(node),
  depth: node.depth,
});

const edgeView = (edge: MemoryGraphEdge): Record<string, unknown> => ({
  id: edge.id,
  from: edge.from,
  to: edge.to,
  link_type: edge.linkType,
  reason: edge.reason,
  ...(edge.removed ? { removed: true } : {}),
});

export function graphView(graph: MemoryGraph): Record<string, unknown> {
  return {
    root_id: graph.rootId,
    depth: graph.depth,
    nodes: graph.nodes.map(nodeView),
    edges: graph.edges.map(edgeView),
    truncated: graph.truncated,
  };
}

/** The same read as `graphView` without the edges: the records around one record. */
export function neighboursView(graph: MemoryGraph): Record<string, unknown> {
  const [root, ...others] = graph.nodes;
  return {
    record: memoryGraphRecordView(root!),
    depth: graph.depth,
    neighbours: others.map(nodeView),
    truncated: graph.truncated,
  };
}

export function pathView(path: MemoryPath): Record<string, unknown> {
  return {
    found: path.found,
    length: path.length,
    nodes: path.nodes.map(nodeView),
    edges: path.edges.map(edgeView),
  };
}

export function backlinksView(backlinks: MemoryBacklinks): Record<string, unknown> {
  return {
    record: memoryGraphRecordView(backlinks.record),
    total: backlinks.total,
    backlinks: backlinks.groups.map((group) => ({
      link_type: group.linkType,
      label: group.label,
      count: group.count,
      links: group.links.map((link) => ({
        link_id: link.linkId,
        reason: link.reason,
        created_at: link.createdAt.toISOString(),
        created_by_name: link.createdByName,
        ...(link.removedAt ? { removed_at: link.removedAt.toISOString() } : {}),
        from: memoryGraphRecordView(link.from),
        ...(link.mention === undefined ? {} : { mention: link.mention }),
      })),
    })),
    truncated: backlinks.truncated,
  };
}
