import { describe, expect, it } from 'vitest';
import {
  LocalMemoryStore,
  MEMORY_GRAPH_LIMITS,
  MEMORY_LINT_KINDS,
  MEMORY_LINT_LIMITS,
  callMemoryTool,
  deriveMemorySpace,
  type MemoryCreateChange,
  type MemoryLinkType,
  type MemoryLintReport,
  type MemoryUpdatePatch,
} from '../src/index.js';
import {
  BACKENDS,
  expectMemoryError,
  fixtureA as a,
  fixtureB as b,
  harness,
  testClock,
} from './helpers.js';

function setupWith(make: (typeof BACKENDS)[number]['make'], webBaseUrl?: string) {
  const clock = testClock();
  const { store } = harness(make(), { now: clock.now, ...(webBaseUrl ? { webBaseUrl } : {}) });
  const create = async (
    title: string,
    type: MemoryCreateChange['type'] = 'note',
    extra: Partial<MemoryCreateChange> = {},
  ) =>
    (await store.commitChange({ ...a, change: { kind: 'create', type, title, ...extra } })).record
      .id;
  const link = (fromId: string, toId: string, linkType: MemoryLinkType = 'related_to') =>
    store.commitChange({ ...a, change: { kind: 'link', fromId, toId, linkType } });
  const unlink = (fromId: string, toId: string, linkType: MemoryLinkType = 'related_to') =>
    store.commitChange({
      ...a,
      change: { kind: 'unlink', fromId, toId, linkType, reason: 'Wrong' },
    });
  const archive = (id: string) =>
    store.commitChange({ ...a, change: { kind: 'archive', id, reason: 'Old' } });
  const update = async (id: string, patch: MemoryUpdatePatch) =>
    store.commitChange({
      ...a,
      change: {
        kind: 'update',
        id,
        expectedRevision: (await store.getRecord(id, a)).record.revision,
        reason: 'Edit',
        patch,
      },
    });
  return { store, clock, create, link, unlink, archive, update };
}

describe.each(BACKENDS)('knowledge types and link types ($name)', ({ make }) => {
  it('stores people, concepts and sources with checked fields', async () => {
    const { store, create } = setupWith(make);
    const person = await create('Ana', 'person', { fields: { role: 'CTO', org: 'Acme' } });
    const source = await create('Paper', 'source', {
      fields: { url: 'https://example.com/a?b=1', author: 'Ana', published_on: '2026-01-31' },
    });
    await create('Idea', 'concept');
    expect((await store.getRecord(person, a)).record).toMatchObject({
      status: 'active',
      fields: { role: 'CTO', org: 'Acme' },
    });
    expect((await store.getRecord(source, a)).space).toBe('knowledge');
    const found = await store.search({ type: 'concept' }, a);
    expect(found.items.map((hit) => hit.record.title)).toEqual(['Idea']);
    expect((await store.getSummary({}, a)).byType).toMatchObject({
      person: 1,
      concept: 1,
      source: 1,
      note: 0,
    });
    const bad: Array<[MemoryCreateChange['type'], Partial<MemoryCreateChange>]> = [
      ['person', { fields: { url: 'https://example.com' } }],
      ['person', { fields: { role: '' } }],
      ['person', { status: 'accepted' }],
      ['source', { fields: { url: 'javascript:alert(1)' } }],
      ['source', { fields: { url: 'https://' } }],
      ['source', { fields: { published_on: '2026-02-30' } }],
      ['concept', { fields: { role: 'x' } }],
      ['note', { fields: { role: 'x' } }],
    ];
    for (const [type, extra] of bad) {
      await expectMemoryError(create('Bad', type, extra), 'validation_failed');
    }
    await expectMemoryError(
      create('Bad', 'person', { fields: { role: `ghp_${'a1B2'.repeat(9)}` } }),
      'secret_detected',
    );
  });

  it('checks references and supersedes links', async () => {
    const { store, create, link } = setupWith(make);
    const source = await create('Paper', 'source');
    const note = await create('Note');
    const [one, two, three] = [
      await create('One', 'decision'),
      await create('Two', 'decision'),
      await create('Three', 'decision'),
    ];
    await link(note, source, 'references');
    await expectMemoryError(link(source, note, 'references'), 'link_rule_violation');
    await expectMemoryError(link(note, one, 'supersedes'), 'link_rule_violation');
    await link(two, one, 'supersedes');
    await link(three, two, 'supersedes');
    await expectMemoryError(link(one, three, 'supersedes'), 'cycle_detected');
    // Nothing else changes: the old decision keeps its status.
    expect((await store.getRecord(one, a)).record).toMatchObject({
      status: 'proposed',
      revision: 1,
    });
    expect((await store.getRecord(two, a)).linksIn[0]!.label).toBe('superseded by');
    expect((await store.getRecord(source, a)).linksIn[0]!.label).toBe('referenced by');
  });

  it('keeps the new types in Knowledge, also inside a project', async () => {
    const { store, create } = setupWith(make);
    const project = await create('Launch', 'project');
    const inside = { parentProjectId: project };
    const person = await create('Ana', 'person', inside);
    const moved = await create('Term', 'concept', { ...inside, fields: { space: 'project' } });
    expect((await store.getRecord(person, a)).space).toBe('knowledge');
    expect((await store.getRecord(moved, a)).space).toBe('project');
    const knowledge = await store.search({ space: 'knowledge' }, a);
    expect(knowledge.items.map((hit) => hit.record.id)).toEqual([person]);
    expect(
      deriveMemorySpace({ type: 'note', fields: {} }, { isCompanyHub: false, inProject: true }),
    ).toBe('project');
  });
});

describe.each(BACKENDS)('graph reads ($name)', ({ make }) => {
  it('groups backlinks by type, with the mentioning line', async () => {
    const { store, create, link, unlink, archive } = setupWith(make, 'https://unisoul.example');
    const target = await create('Target');
    const page = await create('Page', 'note', { body: 'Intro\n\nSee [[Target]] first.' });
    const related = await create('Related');
    const outgoing = await create('Outgoing', 'source');
    const gone = await create('Gone');
    const old = await create('Old', 'note', { body: '[[Target]]' });
    await link(target, related);
    await link(target, outgoing, 'references');
    await link(gone, target);
    await unlink(gone, target);
    await archive(old);

    const result = await store.getBacklinks(target, {}, a);
    expect(result).toMatchObject({ total: 2, truncated: false, record: { ref: '#1' } });
    expect(
      result.groups.map(({ linkType, label, count, links }) => [
        linkType,
        label,
        count,
        links.map(({ from }) => from.id),
      ]),
    ).toEqual([
      ['related_to', 'related', 1, [related]],
      ['mentions', 'mentioned by', 1, [page]],
    ]);
    expect(result.groups[1]!.links[0]).toMatchObject({
      mention: { line: 3, text: 'See [[Target]] first.' },
      from: { url: `https://unisoul.example/my-anything/memory/${page}`, space: 'knowledge' },
    });
    expect((await store.getBacklinks(target, { includeArchived: true }, a)).total).toBe(3);
    expect((await store.getBacklinks(target, { includeRemoved: true }, a)).total).toBe(3);
    expect((await store.getBacklinks(target, { linkTypes: ['mentions'] }, a)).total).toBe(1);
    await expectMemoryError(store.getBacklinks(target, {}, b), 'not_found');
    await expectMemoryError(
      store.getBacklinks(target, { linkTypes: ['likes' as MemoryLinkType] }, a),
      'validation_failed',
    );
  });

  it('walks up to three links out, with filters', async () => {
    const { store, create, link, unlink, archive } = setupWith(make);
    const ids: string[] = [];
    for (const title of ['A', 'B', 'C', 'D', 'E']) ids.push(await create(title));
    const [A, B, C, D, E] = ids as [string, string, string, string, string];
    for (const [from, to] of [
      [A, B],
      [B, C],
      [C, D],
      [D, E],
      [A, C],
    ] as const) {
      await link(from, to);
    }
    const task = await create('T', 'task');
    await link(A, task);
    const other = await create('O');
    await link(task, other);

    const titles = async (options: Parameters<typeof store.getGraph>[1]) =>
      (await store.getGraph(A, options, a)).nodes.map(({ title, depth }) => `${title}${depth}`);
    expect((await titles({})).sort()).toEqual(['A0', 'B1', 'C1', 'T1']);
    expect((await titles({ depth: 3 })).sort()).toEqual(
      ['A0', 'B1', 'C1', 'D2', 'E3', 'O2', 'T1'].sort(),
    );
    // The filter also stops the walk: O is only reached through the task.
    expect((await titles({ depth: 3, types: ['note'] })).sort()).toEqual(
      ['A0', 'B1', 'C1', 'D2', 'E3'].sort(),
    );
    expect(await titles({ depth: 3, linkTypes: ['contains'] })).toEqual(['A0']);
    const near = await store.getGraph(A, { types: ['note'] }, a);
    // Links between the neighbours count too.
    expect(near.edges).toHaveLength(3);

    await archive(C);
    await unlink(A, B);
    expect((await titles({ depth: 3 })).sort()).toEqual(['A0', 'O2', 'T1']);
    expect((await titles({ depth: 1, includeArchived: true })).sort()).toEqual(['A0', 'C1', 'T1']);
    const withRemoved = await store.getGraph(A, { includeRemoved: true }, a);
    expect(withRemoved.nodes.map((node) => node.id)).toContain(B);
    expect(withRemoved.edges.some((edge) => edge.removed)).toBe(true);
    // The record asked for is returned even when it is archived.
    expect((await store.getGraph(C, {}, a)).nodes[0]).toMatchObject({ id: C, archived: true });

    for (const options of [
      { depth: 4 },
      { depth: 0 },
      { depth: 1.5 },
      { limit: 0 },
      { types: [] },
    ]) {
      await expectMemoryError(store.getGraph(A, options, a), 'validation_failed');
    }
    await expectMemoryError(store.getGraph(A, {}, b), 'not_found');
  });

  it('finds a shortest path of up to four links', async () => {
    const { store, create, link, archive } = setupWith(make);
    const ids: string[] = [];
    for (let index = 0; index < 6; index += 1) ids.push(await create(`P${index}`));
    for (let index = 0; index < 5; index += 1) await link(ids[index]!, ids[index + 1]!);
    const path = await store.getPath(ids[0]!, ids[4]!, {}, a);
    expect(path).toMatchObject({ found: true, length: 4 });
    expect(path.nodes.map((node) => node.id)).toEqual(ids.slice(0, 5));
    expect(path.edges).toHaveLength(4);
    expect(await store.getPath(ids[0]!, ids[5]!, {}, a)).toEqual({
      found: false,
      length: null,
      nodes: [],
      edges: [],
    });
    expect((await store.getPath(ids[0]!, ids[4]!, { depth: 3 }, a)).found).toBe(false);
    expect((await store.getPath(ids[2]!, ids[2]!, {}, a)).length).toBe(0);
    await link(ids[0]!, ids[3]!);
    expect((await store.getPath(ids[0]!, ids[4]!, {}, a)).length).toBe(2);
    await archive(ids[3]!);
    expect((await store.getPath(ids[0]!, ids[4]!, {}, a)).found).toBe(false);
    expect((await store.getPath(ids[0]!, ids[4]!, { includeArchived: true }, a)).length).toBe(2);
    expect((await store.getPath(ids[0]!, ids[3]!, {}, a)).length).toBe(1);
  });
});

describe.each(BACKENDS)('lint ($name)', ({ make }) => {
  const kinds = (report: MemoryLintReport) =>
    report.findings.map(({ kind, record }) => `${kind}: ${record.title}`).sort();

  it('finds nothing in an empty or tidy workspace', async () => {
    const { store, create, link } = setupWith(make);
    expect(await store.lint({}, a)).toMatchObject({
      total: 0,
      findings: [],
      summary: 'No problems found in 0 records (0 Knowledge pages).',
    });
    const hub = await create('Company', 'note', { body: 'Us.' });
    await store.addHub({ id: hub }, a);
    await link(hub, await create('Pricing', 'note', { body: 'Text' }));
    const project = await create('Launch', 'project');
    await create('Untouched task', 'task', { parentProjectId: project });
    await create('Loose task', 'task');
    const report = await store.lint({}, a);
    expect(report.findings).toEqual([]);
    expect(report.checked).toEqual({ records: 5, knowledgePages: 2 });
  });

  it('reports broken links, orphans, empty and stale pages', async () => {
    const { store, clock, create, archive } = setupWith(make);
    const hub = await create('Company', 'note', { body: 'Us.' });
    await store.addHub({ id: hub }, a);
    await create('Twin', 'note', { body: 'x' });
    await create('Twin', 'note', { body: 'x' });
    await create('Task', 'task', { body: 'Do [[Missing]]\nand [[Twin]]' });
    await create('Contact', 'person', { fields: { role: 'CTO' } });
    await create('Blank person', 'person');
    await archive(await create('Archived', 'note', { body: '[[Missing]]' }));
    clock.set('2027-03-01T00:00:00.000Z');
    await create('Blank', 'note', { body: '  \n' });
    const report = await store.lint({ staleDays: 60 }, a);
    expect(kinds(report)).toEqual(
      [
        'broken_link: Task',
        'broken_link: Task',
        'orphan_page: Twin',
        'orphan_page: Twin',
        'orphan_page: Contact',
        'orphan_page: Blank person',
        'orphan_page: Blank',
        'empty_page: Blank person',
        'empty_page: Blank',
        'stale_page: Company',
        'stale_page: Twin',
        'stale_page: Twin',
        'stale_page: Contact',
        'stale_page: Blank person',
      ].sort(),
    );
    expect(report.counts).toEqual({
      superseded_active: 0,
      superseded_linked: 0,
      broken_link: 2,
      broken_citation: 0,
      orphan_page: 5,
      empty_page: 2,
      stale_page: 5,
    });
    expect(report.summary).toBe(
      '14 problems in 7 records (6 Knowledge pages): 2 broken wikilinks, 5 orphan pages, 2 empty pages, 5 stale pages.',
    );
    expect(report.findings[0]).toMatchObject({
      kind: 'broken_link',
      severity: 'warning',
      record: { ref: '#4', title: 'Task', url: null },
      link: { target: 'Missing', reason: 'missing', line: 1 },
    });
    expect(report.findings.at(-1)!.severity).toBe('info');
    // The default is 180 days.
    expect((await store.lint({}, a)).counts.stale_page).toBe(0);
    const short = await store.lint({ staleDays: 60, limit: 3 }, a);
    expect([short.findings.length, short.total, short.truncated]).toEqual([3, 14, true]);
    for (const options of [{ staleDays: 0 }, { staleDays: 1.5 }, { limit: 0 }]) {
      await expectMemoryError(store.lint(options, a), 'validation_failed');
    }
  });

  it('reports superseded decisions still active or still linked', async () => {
    const { store, create, link, update } = setupWith(make);
    const body = 'Text';
    const accepted = { status: 'accepted', body };
    const hub = await create('Company', 'note', { body });
    await store.addHub({ id: hub }, a);
    const old = await create('Old', 'decision', accepted);
    const next = await create('New', 'decision', { ...accepted, body: 'Replaces [[Old]].' });
    const draft = await create('Draft', 'decision', { body });
    await link(hub, old);
    await link(draft, next, 'supersedes');
    await link(next, old, 'supersedes');
    let report = await store.lint({}, a);
    // Draft is only proposed, so New still stands.
    expect(kinds(report)).toEqual(['superseded_active: Old', 'superseded_linked: Company']);
    expect(report.findings[0]).toMatchObject({
      severity: 'error',
      record: { id: old },
      related: { id: next },
    });
    expect(report.findings[1]).toMatchObject({ record: { id: hub }, related: { id: old } });

    await update(old, { status: 'superseded' });
    expect(kinds(await store.lint({}, a))).toEqual(['superseded_linked: Company']);
    // Once the hub links the new decision as well, the old one is history.
    await link(hub, next);
    expect((await store.lint({}, a)).total).toBe(0);

    await link(hub, await create('Tagged', 'note', { body, tags: ['superseded'] }));
    report = await store.lint({}, a);
    expect(kinds(report)).toEqual(['superseded_active: Tagged']);
    expect(report.findings[0]!.severity).toBe('warning');
  });

  it('checks only one hub and what it links to when asked', async () => {
    const { store, create, link, archive } = setupWith(make);
    const hub = await create('Company', 'note', { body: 'Us.' });
    await store.addHub({ id: hub }, a);
    await link(hub, await create('Empty and linked'));
    await create('Empty elsewhere');
    const report = await store.lint({ id: '#1' }, a);
    expect(kinds(report)).toEqual(['empty_page: Empty and linked']);
    expect(report.checked.records).toBe(2);
    await expectMemoryError(store.lint({ id: hub }, b), 'not_found');
    expect((await store.lint({}, b)).checked.records).toBe(0);
    await archive(hub);
    await expectMemoryError(store.lint({ id: hub }, a), 'record_archived');
  });
});

describe('graph tools', () => {
  const setup = async () => {
    const store = new LocalMemoryStore(BACKENDS[0]!.make());
    const call = (args: Record<string, unknown>, kind: 'read' | 'write' = 'read') =>
      callMemoryTool(store, kind, args);
    const ok = async (args: Record<string, unknown>, kind: 'read' | 'write' = 'read') => {
      const result = await call(args, kind);
      if (!result.ok) throw new Error(result.error.message);
      return result.payload;
    };
    await ok({ action: 'create', type: 'note', title: 'One', body: 'x' }, 'write');
    await ok({ action: 'create', type: 'note', title: 'Two', body: '[[One]] [[No]]' }, 'write');
    await ok({ action: 'create', type: 'source', title: 'Three' }, 'write');
    await ok({ action: 'link', from_id: 2, to_id: 3, link_type: 'references' }, 'write');
    return { store, call, ok };
  };

  it('answers backlinks, neighbours, graph, path and lint in snake_case', async () => {
    const { ok } = await setup();
    const backlinks = await ok({ action: 'backlinks', id: '#1' });
    expect(backlinks).toMatchObject({
      action: 'backlinks',
      total: 1,
      truncated: false,
      backlinks: [
        {
          link_type: 'mentions',
          label: 'mentioned by',
          count: 1,
          links: [{ from: { ref: '#2' }, mention: { line: 1, text: '[[One]] [[No]]' } }],
        },
      ],
    });
    const neighbours = await ok({ action: 'neighbours', id: 1, depth: 2 });
    expect(neighbours).toMatchObject({
      record: { ref: '#1' },
      depth: 2,
      neighbours: [
        { ref: '#2', depth: 1, is_company_hub: false, space: 'knowledge' },
        { ref: '#3', depth: 2 },
      ],
    });
    const graph = await ok({ action: 'graph', id: 2, link_types: ['references'] });
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toEqual([
      expect.objectContaining({ link_type: 'references', reason: 'link' }),
    ]);
    const path = await ok({ action: 'path', from_id: 1, to_id: '#3' });
    expect(path).toMatchObject({ found: true, length: 2 });
    const lint = await ok({ action: 'lint' });
    expect(Object.keys(lint.counts as object)).toEqual([...MEMORY_LINT_KINDS]);
    expect(lint).toMatchObject({
      total: 2,
      stale_days: MEMORY_LINT_LIMITS.staleDaysDefault,
      checked: { records: 3, knowledge_pages: 3 },
      findings: [
        { kind: 'broken_link', record: { ref: '#2' }, link: { target: 'No' } },
        { kind: 'empty_page', record: { ref: '#3' } },
      ],
    });
  });

  it('checks arguments per action', async () => {
    const { call } = await setup();
    for (const [args, code] of [
      [{ action: 'backlinks' }, 'validation_failed'],
      [{ action: 'path', from_id: 1 }, 'validation_failed'],
      [{ action: 'graph', id: 1, depth: 4 }, 'validation_failed'],
      [{ action: 'graph', id: 1, types: 'note' }, 'validation_failed'],
      [{ action: 'lint', stale_days: 'x' }, 'validation_failed'],
      [{ action: 'lint', depth: 1 }, 'unknown_field'],
      [{ action: 'path', from_id: 1, to_id: 2, types: ['note'] }, 'unknown_field'],
    ] as const) {
      expect(await call(args)).toMatchObject({ ok: false, error: { code } });
    }
  });

  it('caps a graph read and says so', async () => {
    const { store } = await setup();
    const hub = (
      await store.commitChange({ change: { kind: 'create', type: 'note', title: 'Hub' } })
    ).record.id;
    for (let index = 0; index < MEMORY_GRAPH_LIMITS.nodesMax; index += 1) {
      await store.commitChange({
        change: { kind: 'create', type: 'note', title: `Page ${index}`, body: '[[Hub]]' },
      });
    }
    const full = await store.getGraph(hub);
    expect([full.nodes.length, full.truncated]).toEqual([MEMORY_GRAPH_LIMITS.nodesMax, true]);
    const small = await store.getGraph(hub, { limit: 5 });
    expect([small.nodes.length, small.edges.length, small.truncated]).toEqual([5, 4, true]);
  });
});
