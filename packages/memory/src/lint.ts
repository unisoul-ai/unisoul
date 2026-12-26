/**
 * Wiki lint: what in a workspace's memory needs a person or an Agent to tidy
 * up. Read-only and pure; the engine loads the records and links and resolves
 * the wikilinks.
 */
import type { WorkspaceFile } from './files.js';
import { memoryGraphRecordView } from './graph.js';
import {
  MEMORY_LINT_KINDS,
  MEMORY_LINT_SEVERITIES,
  type MemoryGraphRecord,
  type MemoryLink,
  type MemoryLintFinding,
  type MemoryLintKind,
  type MemoryLintReport,
  type MemoryRecord,
  type MemoryUnresolvedLink,
} from './types.js';

/** A tag that says a page is out of date. */
export const MEMORY_SUPERSEDED_TAG = 'superseded';

const DAY_MS = 24 * 60 * 60 * 1000;

/** One record that is not archived, with what its body's wikilinks resolved to. */
export interface LintRecord {
  record: MemoryRecord;
  view: MemoryGraphRecord;
  /** Ids of the records its body names. */
  mentions: readonly string[];
  unresolved: readonly MemoryUnresolvedLink[];
  /** Archived Files it still cites. */
  archivedFiles?: readonly WorkspaceFile[];
}

const KIND_WORDS: Record<MemoryLintKind, [one: string, many: string]> = {
  superseded_active: ['superseded page still active', 'superseded pages still active'],
  superseded_linked: ['link to a superseded decision', 'links to superseded decisions'],
  broken_link: ['broken wikilink', 'broken wikilinks'],
  broken_citation: ['citation of an archived File', 'citations of archived Files'],
  orphan_page: ['orphan page', 'orphan pages'],
  empty_page: ['empty page', 'empty pages'],
  stale_page: ['stale page', 'stale pages'],
};

const count = (value: number, [one, many]: readonly [string, string]): string =>
  `${value} ${value === 1 ? one : many}`;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** No body, and no fields that say something instead (a source's url, a person's role). */
function isEmptyPage(record: MemoryRecord): boolean {
  if (record.body.trim() !== '') return false;
  if (record.type !== 'person' && record.type !== 'source') return true;
  return Object.keys(record.fields).every((key) => key === 'space');
}

export function buildLintReport(input: {
  /** Every record that is not archived, in the whole workspace. */
  records: readonly LintRecord[];
  /** Every active link of the workspace. */
  links: readonly MemoryLink[];
  /** Report only on these ids. null for all. */
  scope: ReadonlySet<string> | null;
  staleDays: number;
  limit: number;
  now: Date;
}): MemoryLintReport {
  const byId = new Map(input.records.map((item) => [item.record.id, item]));
  const findings: MemoryLintFinding[] = [];

  /** Records each record is linked to, whatever the type or direction. */
  const linked = new Map<string, Set<string>>();
  const join = (left: string, right: string) => {
    if (left === right || !byId.has(left) || !byId.has(right)) return;
    for (const [from, to] of [
      [left, right],
      [right, left],
    ] as const) {
      const set = linked.get(from);
      if (set) set.add(to);
      else linked.set(from, new Set([to]));
    }
  };
  /** Ordered pairs `from` points `to` as something current: related_to both ways, and mentions. */
  const pointers: Array<[from: string, to: string]> = [];
  /** Decision id to the live, accepted decisions that supersede it. */
  const replacedBy = new Map<string, LintRecord[]>();
  for (const { fromId, toId, linkType } of input.links) {
    join(fromId, toId);
    if (linkType === 'related_to') pointers.push([fromId, toId], [toId, fromId]);
    if (linkType !== 'supersedes') continue;
    const from = byId.get(fromId);
    // A proposed decision has not replaced anything yet.
    if (!from || !byId.has(toId) || from.record.status === 'proposed') continue;
    replacedBy.set(toId, [...(replacedBy.get(toId) ?? []), from]);
  }
  for (const { record, mentions } of input.records) {
    for (const id of mentions) {
      join(record.id, id);
      pointers.push([record.id, id]);
    }
  }

  // Superseded, but not marked so.
  const superseded = new Set<string>();
  for (const { record, view } of input.records) {
    const by = replacedBy.get(record.id)?.[0];
    if (record.type === 'decision' && (record.status === 'superseded' || by)) {
      superseded.add(record.id);
    }
    if (record.status === 'superseded') continue;
    if (by) {
      findings.push({
        kind: 'superseded_active',
        severity: 'error',
        record: view,
        related: by.view,
        detail: `"${by.record.title}" supersedes this decision, but its status is still ${record.status}. Set it to superseded.`,
      });
    } else if (view.space === 'knowledge' && record.tags.includes(MEMORY_SUPERSEDED_TAG)) {
      findings.push({
        kind: 'superseded_active',
        severity: 'warning',
        record: view,
        detail: `This ${record.type} is tagged ${MEMORY_SUPERSEDED_TAG} but still ${record.status}. ${record.type === 'decision' ? 'Set its status to superseded' : 'Archive it'}, or remove the tag.`,
      });
    }
  }

  // Knowledge that still points at a superseded decision and not at what replaced it.
  const reported = new Set<string>();
  for (const [fromId, toId] of pointers) {
    const from = byId.get(fromId);
    const to = byId.get(toId);
    if (!from || !to || !superseded.has(toId) || superseded.has(fromId)) continue;
    if (from.view.space !== 'knowledge' || reported.has(`${fromId}:${toId}`)) continue;
    const by = replacedBy.get(toId) ?? [];
    const knows = by.some(
      ({ record }) => record.id === fromId || linked.get(fromId)?.has(record.id),
    );
    if (knows) continue;
    reported.add(`${fromId}:${toId}`);
    findings.push({
      kind: 'superseded_linked',
      severity: 'warning',
      record: from.view,
      related: to.view,
      detail: `This ${from.record.type} links to "${to.record.title}", which is superseded. ${by[0] ? `Link to "${by[0].record.title}" instead` : 'Link to the decision that replaced it'}, or remove the link.`,
    });
  }

  const staleBefore = input.now.getTime() - input.staleDays * DAY_MS;
  for (const { record, view, unresolved, archivedFiles } of input.records) {
    for (const link of unresolved) {
      findings.push({
        kind: 'broken_link',
        severity: 'warning',
        record: view,
        link,
        detail:
          link.reason === 'missing'
            ? `Line ${link.line} links to [[${link.target}]], but no record has that title, alias or ref. Create it, or fix the link.`
            : `Line ${link.line} links to [[${link.target}]], but several records have that name. Link by ref instead, like [[#12]].`,
      });
    }
    for (const { id, filename, title } of archivedFiles ?? []) {
      findings.push({
        kind: 'broken_citation',
        severity: 'warning',
        record: view,
        file: { id, filename, title },
        detail: `This ${record.type} cites the File "${title ?? filename}", which is archived. Cite a current File instead, or unarchive it.`,
      });
    }
    if (view.space !== 'knowledge') continue;
    if (!view.isCompanyHub && !linked.has(record.id)) {
      findings.push({
        kind: 'orphan_page',
        severity: 'warning',
        record: view,
        detail: `Nothing links to this ${record.type} and it links to nothing. Link it to a Knowledge Hub with related_to, or archive it.`,
      });
    }
    if (isEmptyPage(record)) {
      findings.push({
        kind: 'empty_page',
        severity: 'warning',
        record: view,
        detail: `This ${record.type} has a title and no content. Write it up, or archive it.`,
      });
    }
    // A superseded decision is history: nobody needs to refresh it.
    if (record.updatedAt.getTime() <= staleBefore && !superseded.has(record.id)) {
      const days = Math.floor((input.now.getTime() - record.updatedAt.getTime()) / DAY_MS);
      findings.push({
        kind: 'stale_page',
        severity: 'info',
        record: view,
        detail: `Last updated ${days} days ago, on ${record.updatedAt.toISOString().slice(0, 10)}. Check that it is still true, then update or archive it.`,
      });
    }
  }

  const { scope } = input;
  const inScope = findings
    .filter(({ record }) => !scope || scope.has(record.id))
    .sort(
      (left, right) =>
        MEMORY_LINT_SEVERITIES.indexOf(left.severity) -
          MEMORY_LINT_SEVERITIES.indexOf(right.severity) ||
        MEMORY_LINT_KINDS.indexOf(left.kind) - MEMORY_LINT_KINDS.indexOf(right.kind) ||
        compareText(left.record.title.toLowerCase(), right.record.title.toLowerCase()) ||
        compareText(left.record.id, right.record.id) ||
        (left.link?.line ?? 0) - (right.link?.line ?? 0) ||
        compareText(left.related?.id ?? '', right.related?.id ?? '') ||
        compareText(left.file?.id ?? '', right.file?.id ?? ''),
    );
  const counts = Object.fromEntries(
    MEMORY_LINT_KINDS.map((kind) => [kind, inScope.filter((item) => item.kind === kind).length]),
  ) as Record<MemoryLintKind, number>;
  const checked = input.records.filter(({ record }) => !scope || scope.has(record.id));
  const pages = checked.filter(({ view }) => view.space === 'knowledge').length;
  const where = `${count(checked.length, ['record', 'records'])} (${count(pages, ['Knowledge page', 'Knowledge pages'])})`;
  const parts = MEMORY_LINT_KINDS.filter((kind) => counts[kind] > 0).map((kind) =>
    count(counts[kind], KIND_WORDS[kind]),
  );
  return {
    summary:
      inScope.length === 0
        ? `No problems found in ${where}.`
        : `${count(inScope.length, ['problem', 'problems'])} in ${where}: ${parts.join(', ')}.`,
    checked: { records: checked.length, knowledgePages: pages },
    staleDays: input.staleDays,
    total: inScope.length,
    counts,
    findings: inScope.slice(0, input.limit),
    truncated: inScope.length > input.limit,
  };
}

/** The report as a tool payload (snake_case). */
export function lintReportView(report: MemoryLintReport): Record<string, unknown> {
  return {
    summary: report.summary,
    checked: {
      records: report.checked.records,
      knowledge_pages: report.checked.knowledgePages,
    },
    stale_days: report.staleDays,
    total: report.total,
    counts: report.counts,
    findings: report.findings.map((finding) => ({
      kind: finding.kind,
      severity: finding.severity,
      record: memoryGraphRecordView(finding.record),
      detail: finding.detail,
      ...(finding.link ? { link: finding.link } : {}),
      ...(finding.file ? { file: finding.file } : {}),
      ...(finding.related ? { related: memoryGraphRecordView(finding.related) } : {}),
    })),
    truncated: report.truncated,
  };
}
