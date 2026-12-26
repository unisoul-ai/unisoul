import { describe, expect, it } from 'vitest';
import {
  LocalMemoryStore,
  WIKILINK_REMOVED_REASON,
  callMemoryTool,
  findMention,
  parseWikilinks,
  type MemoryCreateChange,
  type MemoryStore,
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

const targets = (body: string) => parseWikilinks(body).map((link) => link.target);

describe('parseWikilinks', () => {
  it('reads targets, labels and positions', () => {
    expect(parseWikilinks('One\nSee [[ Pricing ]] and [[DEV-12|the task]].')).toEqual([
      { target: 'Pricing', label: null, line: 2, column: 4 },
      { target: 'DEV-12', label: 'the task', line: 2, column: 22 },
    ]);
    expect(targets('| [[Pricing\\|price]] | [[#4]] |')).toEqual(['Pricing', '#4']);
  });

  it('leaves out code, escapes and things that are not links', () => {
    expect(
      targets(
        [
          'Use `[[inline]]` and ``a ` [[double]]`` but [[Real]].',
          '```md',
          '[[fenced]]',
          '~~~',
          '```',
          '- item',
          '  ~~~~',
          '  [[nested]]',
          '  ~~~',
          '  ~~~~',
          '> ```',
          '> [[quoted]]',
          '> ```',
          'A lone ` tick, then [[After]] it.',
          '',
          'Another ` tick.',
          '',
          'Code over `two',
          'lines [[hidden]]` here.',
          '\\[[escaped]] [[]] [[ ]] [[a',
          'b]] [single] [[|label]]',
        ].join('\n'),
      ),
    ).toEqual(['Real', 'After']);
    expect(targets('```\n[[never closed]]')).toEqual([]);
    expect(targets('```inline``` [[Shown]]')).toEqual(['Shown']);
  });

  it('stays fast on hostile bodies', () => {
    const start = performance.now();
    for (const part of ['[[', '`', '` `` ', '[[a|', '- ', '> ', '[[a]]']) {
      parseWikilinks(`[[${part.repeat(100_000 / part.length)}`);
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('finds the line that names a record, shortened when it is long', () => {
    const record = { id: 'x', number: 7, title: 'Pricing', aliases: ['Rates'] };
    expect(findMention('A\n  See [[rates]].', record)).toEqual({ line: 2, text: 'See [[rates]].' });
    expect(findMention('[[DEV-7]]', record)).toEqual({ line: 1, text: '[[DEV-7]]' });
    expect(findMention('[[Other]]', record)).toBeNull();
    const long = findMention(`${'x '.repeat(400)}[[Pricing]]${' y'.repeat(400)}`, record)!;
    expect(long.text).toContain('[[Pricing]]');
    expect(long.text.length).toBeLessThanOrEqual(282);
  });
});

describe.each(BACKENDS)('wikilinks in bodies ($name)', ({ make }) => {
  const setup = () => {
    const { store } = harness(make(), { now: testClock().now });
    const create = (title: string, body = '', extra: Partial<MemoryCreateChange> = {}, where = a) =>
      store.commitChange({
        ...where,
        change: { kind: 'create', type: 'note', title, body, ...extra },
      });
    const update = async (id: string, patch: MemoryUpdatePatch, extra = {}) => {
      const { record } = await store.getRecord(id, a);
      return store.commitChange({
        ...a,
        change: {
          kind: 'update',
          id,
          expectedRevision: record.revision,
          reason: 'Edit',
          patch,
          ...extra,
        },
      });
    };
    const mentions = async (id: string) =>
      (await store.getRecord(id, a)).linksOut
        .filter((link) => link.linkType === 'mentions')
        .map((link) => link.other.title)
        .sort();
    return { store, create, update, mentions };
  };

  it('links refs, ids, titles in any case, then aliases', async () => {
    const { store, create, mentions } = setup();
    const project = (await create('Dev', '', { type: 'project', key: 'DEV' })).record;
    const task = (await create('Task', '', { type: 'task', parentProjectId: project.id })).record;
    const byId = (await create('By id')).record;
    await create('Brand Voice', '', { aliases: ['Tone of voice'] });
    // An alias that is another record's title: the title wins.
    await create('Decoy', '', { aliases: ['brand voice'] });
    const page = await create(
      'Page',
      `[[${task.ref}]] [[#1]] [[${byId.id}]] [[brand  VOICE|x]] [[tone of voice]] [[Page]]`,
    );
    expect(page).not.toHaveProperty('unresolvedLinks');
    expect(await mentions(page.record.id)).toEqual(['Brand Voice', 'By id', 'Dev', 'Task']);
    const back = (await store.getRecord(task.id, a)).linksIn;
    expect(back.map((link) => link.label)).toEqual(['part of', 'mentioned by']);
  });

  it('reports missing and ambiguous targets once each, and links neither', async () => {
    const { create, mentions } = setup();
    await create('Twin');
    await create('Twin');
    await create('Elsewhere', '', {}, b);
    const page = await create('Page', '[[Twin]]\n[[Gone]] [[gone]]\n[[#99]] [[Elsewhere]]');
    expect(page.unresolvedLinks).toEqual([
      { target: 'Twin', reason: 'ambiguous', line: 1 },
      { target: 'Gone', reason: 'missing', line: 2 },
      { target: '#99', reason: 'missing', line: 3 },
      { target: 'Elsewhere', reason: 'missing', line: 3 },
    ]);
    expect(await mentions(page.record.id)).toEqual([]);
  });

  it('prefers a live record to an archived one with the same title', async () => {
    const { store, create, mentions } = setup();
    const old = (await create('Plan')).record;
    await store.commitChange({ ...a, change: { kind: 'archive', id: old.id, reason: 'Old' } });
    const first = await create('First', '[[Plan]]');
    expect(await mentions(first.record.id)).toEqual(['Plan']);
    const live = (await create('Plan')).record;
    const second = await create('Second', '[[Plan]]');
    const link = (await store.getRecord(second.record.id, a)).linksOut[0]!;
    expect(link.other.id).toBe(live.id);
  });

  it('does not take a name like GPT-5 for record 5, and keeps old project keys', async () => {
    const { create, update, mentions } = setup();
    const project = (await create('Dev', '', { type: 'project', key: 'DEV' })).record;
    await create('Two', '', { type: 'task', parentProjectId: project.id });
    const page = (await create('Page', '[[DEV-2]] [[GPT-2]]')).record;
    expect(await mentions(page.id)).toEqual(['Two']);
    await update(project.id, { key: 'NEW' });
    const again = await update(page.id, { tags: ['x'] });
    expect(again.unresolvedLinks).toEqual([{ target: 'GPT-2', reason: 'missing', line: 1 }]);
    expect(await mentions(page.id)).toEqual(['Two']);
    await create('GPT-2');
    expect(await mentions(page.id)).toEqual(['GPT-2', 'Two']);
  });

  it('follows the body on update, leaves manual links alone and adds no revision', async () => {
    const { store, create, update, mentions } = setup();
    const one = (await create('One')).record;
    const two = (await create('Two')).record;
    const page = (await create('Page', '[[One]] [[Two]]')).record;
    await store.commitChange({
      ...a,
      change: { kind: 'link', fromId: page.id, toId: one.id, linkType: 'related_to' },
    });
    const kept = (await store.getRecord(page.id, a)).linksOut.find(
      (link) => link.linkType === 'mentions' && link.other.id === two.id,
    )!;
    const result = await update(page.id, { body: 'Only [[Two]] now' });
    expect(result.revision).toBe(2);
    const { linksOut } = await store.getRecord(page.id, a);
    expect(linksOut.map((link) => [link.linkType, link.other.title]).sort()).toEqual([
      ['mentions', 'Two'],
      ['related_to', 'One'],
    ]);
    // The link that stayed is the same one.
    expect(linksOut.some((link) => link.linkId === kept.linkId)).toBe(true);
    expect((await store.getRecord(one.id, a)).record.revision).toBe(1);

    const removed = await store.getBacklinks(one.id, { includeRemoved: true }, a);
    expect(removed.groups.find((group) => group.linkType === 'mentions')!.links[0]).toMatchObject({
      removedAt: expect.any(Date),
      mention: null,
    });
    await update(page.id, { body: '' });
    expect(await mentions(page.id)).toEqual([]);
    expect(WIKILINK_REMOVED_REASON.length).toBeGreaterThan(0);
  });

  it('links waiting pages when a title or alias appears', async () => {
    const { store, create, update, mentions } = setup();
    const page = (await create('Page', '[[Later]] [[Renamed]] [[Nick (name)]]')).record;
    expect((await update(page.id, { status: 'active' })).unresolvedLinks).toHaveLength(3);
    const later = (await create('LATER')).record;
    expect(await mentions(page.id)).toEqual(['LATER']);
    await update(later.id, { aliases: ['nick (NAME)', 'renamed'] });
    const other = (await create('Other')).record;
    // A title beats an alias, so the link moves.
    await update(other.id, { title: 'Renamed' });
    expect(await mentions(page.id)).toEqual(['LATER', 'Renamed']);
    expect((await store.getRecord(page.id, a)).record.revision).toBe(2);
    // A record in another workspace changes nothing.
    await create('Page two', '[[Foreign]]');
    await create('Foreign', '', {}, b);
    expect((await store.getRecord('#4', a)).linksOut).toEqual([]);
  });

  it('syncs on a sprint move and on unarchive', async () => {
    const { store, create, update, mentions } = setup();
    const sprint = await store.createSprint({ name: 'One' }, a);
    await create('Spec');
    const task = (await create('Task', '', { type: 'task' })).record;
    await update(task.id, { body: '[[Spec]] [[Nope]]' }, { sprintId: sprint.id });
    expect(await mentions(task.id)).toEqual(['Spec']);
    await store.commitChange({ ...a, change: { kind: 'archive', id: task.id, reason: 'x' } });
    await create('Nope');
    expect(await mentions(task.id)).toEqual(['Spec']);
    await store.commitChange({ ...a, change: { kind: 'unarchive', id: task.id, reason: 'x' } });
    expect(await mentions(task.id)).toEqual(['Nope', 'Spec']);
  });

  it('settles links between operations of one batch, and rolls back with it', async () => {
    const { store, mentions, create } = setup();
    const op = (title: string, body: string) => ({
      action: 'create' as const,
      change: { kind: 'create' as const, type: 'note' as const, title, body },
    });
    const { results } = await store.commitBatch(
      { operations: [op('A', '[[B]] [[C]]'), op('B', '[[A]]')] },
      a,
    );
    const [first, second] = results.map((item) => (item.ok ? item.result : null)) as Array<
      Awaited<ReturnType<MemoryStore['commitChange']>>
    >;
    expect(first!.unresolvedLinks).toEqual([{ target: 'C', reason: 'missing', line: 1 }]);
    expect(second).not.toHaveProperty('unresolvedLinks');
    expect(await mentions(first!.record.id)).toEqual(['B']);

    await expectMemoryError(
      store.commitBatch({ operations: [op('C', ''), op('', '')] }, a),
      'validation_failed',
    );
    expect(await mentions(first!.record.id)).toEqual(['B']);
    await create('C');
    expect(await mentions(first!.record.id)).toEqual(['B', 'C']);
  });

  it('refuses mentions links made or removed by hand', async () => {
    const { store, create } = setup();
    const one = (await create('One')).record;
    const page = (await create('Page', '[[One]]')).record;
    for (const kind of ['link', 'unlink'] as const) {
      await expectMemoryError(
        store.commitChange({
          ...a,
          change: { kind, fromId: page.id, toId: one.id, linkType: 'mentions', reason: 'x' },
        }),
        'link_rule_violation',
      );
    }
  });

  it('validates aliases and keeps them in history', async () => {
    const { store, create, update } = setup();
    const page = (await create('Page', '', { aliases: [' A  b ', 'a B', 'C'] })).record;
    expect(page.aliases).toEqual(['A b', 'C']);
    await update(page.id, { tags: ['x'] });
    expect((await store.getRecord(page.id, a)).record.aliases).toEqual(['A b', 'C']);
    await update(page.id, { aliases: [] });
    expect((await store.getRecord(page.id, a)).record).not.toHaveProperty('aliases');
    const history = await store.getHistory(page.id, {}, a);
    expect(history.map(({ snapshot }) => snapshot.aliases)).toEqual([
      undefined,
      ['A b', 'C'],
      ['A b', 'C'],
    ]);
    for (const aliases of [
      'A',
      [''],
      ['a]b'],
      ['x'.repeat(121)],
      Array.from({ length: 11 }, (_, index) => `n${index}`),
    ]) {
      await expectMemoryError(
        create('Bad', '', { aliases: aliases as string[] }),
        'validation_failed',
      );
    }
    await expectMemoryError(
      create('Bad', '', { aliases: [`ghp_${'a1B2'.repeat(9)}`] }),
      'secret_detected',
    );
  });
});

describe('wikilinks in the tools', () => {
  it('returns unresolved_links and aliases only when there are some', async () => {
    const store = new LocalMemoryStore(BACKENDS[0]!.make());
    const call = async (args: Record<string, unknown>) => {
      const result = await callMemoryTool(store, 'write', args);
      if (!result.ok) throw new Error(result.error.message);
      return result.payload as { record: Record<string, unknown>; unresolved_links?: unknown };
    };
    const plain = await call({ action: 'create', type: 'note', title: 'Plain', body: 'Text' });
    expect(Object.keys(plain)).toEqual(['action', 'revision', 'record']);
    expect(plain.record).not.toHaveProperty('aliases');
    const linked = await call({
      action: 'create',
      type: 'note',
      title: 'Linked',
      body: '[[Plain]] [[Nope]]',
      aliases: ['L'],
    });
    expect(linked.unresolved_links).toEqual([{ target: 'Nope', reason: 'missing', line: 1 }]);
    expect(linked.record.aliases).toEqual(['L']);
    const patched = await call({
      action: 'update',
      id: '#2',
      expected_revision: 1,
      reason: 'Other name',
      patch: { aliases: ['M'] },
    });
    expect(patched.record.aliases).toEqual(['M']);
  });
});
