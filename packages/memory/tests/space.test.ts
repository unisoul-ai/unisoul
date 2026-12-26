import { describe, expect, it } from 'vitest';
import {
  HUB_INDEX_PAGES_MAX,
  InMemoryBackend,
  LocalMemoryStore,
  callMemoryTool,
  compareRecordSortKeys,
  deriveMemorySpace,
  hubIndexMarkdown,
  recordFilterPredicate,
  recordSortKey,
  type MemoryBackend,
  type MemoryCreateChange,
  type MemoryRecord,
  type MemorySearchOptions,
  type MemoryStore,
} from '../src/index.js';
import {
  BACKENDS,
  expectMemoryError,
  fixtureA as a,
  fixtureB as b,
  harness,
  testClock,
} from './helpers.js';

const create = async (
  store: MemoryStore,
  type: MemoryCreateChange['type'],
  title: string,
  extra: Partial<MemoryCreateChange> = {},
): Promise<string> =>
  (await store.commitChange({ change: { kind: 'create', type, title, ...extra } })).record.id;

const relate = (store: MemoryStore, fromId: string, toId: string) =>
  store.commitChange({ change: { kind: 'link', fromId, toId, linkType: 'related_to' } });

const titlesIn = async (store: MemoryStore, options: MemorySearchOptions): Promise<string[]> =>
  (await store.search(options)).items.map((hit) => hit.record.title).sort();

describe('deriveMemorySpace', () => {
  const derive = (
    type: MemoryRecord['type'],
    options: { hub?: boolean; inProject?: boolean; space?: string } = {},
  ) =>
    deriveMemorySpace(
      { type, fields: options.space ? { space: options.space } : {} },
      { isCompanyHub: options.hub === true, inProject: options.inProject === true },
    );

  it('applies marker, hub, type, containment, then knowledge', () => {
    expect(derive('note')).toBe('knowledge');
    expect(derive('decision')).toBe('knowledge');
    expect(derive('note', { inProject: true })).toBe('project');
    expect(derive('decision', { inProject: true })).toBe('project');
    expect(derive('project')).toBe('project');
    expect(derive('task')).toBe('project');
    expect(derive('task', { inProject: true })).toBe('project');
    expect(derive('note', { inProject: true, hub: true })).toBe('knowledge');
    expect(derive('project', { hub: true })).toBe('knowledge');
    expect(derive('note', { inProject: true, space: 'knowledge' })).toBe('knowledge');
    expect(derive('note', { space: 'project' })).toBe('project');
    expect(derive('note', { hub: true, space: 'project' })).toBe('project');
    // A stored value that is not a space is ignored, and so is one on a task.
    expect(derive('note', { space: 'attic' })).toBe('knowledge');
    expect(derive('task', { space: 'knowledge' })).toBe('project');
  });
});

describe.each(BACKENDS)('spaces ($name)', (kind) => {
  it('keeps containment above a hub link, and moves with links and markers', async () => {
    const store = new LocalMemoryStore(kind.make());
    const hub = await create(store, 'note', 'Company');
    await store.addHub({ id: hub });
    const project = await create(store, 'project', 'Launch');
    const task = await create(store, 'task', 'Page');
    const note = await create(store, 'note', 'Minutes', { parentProjectId: project });
    for (const id of [project, task, note]) await relate(store, hub, id);
    const space = async (id: string) => (await store.getRecord(id)).space;
    expect(await Promise.all([hub, project, task, note].map(space))).toEqual([
      'knowledge',
      'project',
      'project',
      'project',
    ]);

    const marked = await store.commitChange({
      change: {
        kind: 'update',
        id: note,
        expectedRevision: 1,
        reason: 'Lasting',
        patch: { fields: { space: 'knowledge' } },
      },
    });
    expect(marked.record.fields).toEqual({ space: 'knowledge' });
    expect(await space(note)).toBe('knowledge');
    await store.commitChange({
      change: {
        kind: 'update',
        id: note,
        expectedRevision: 2,
        reason: 'Back to derived',
        patch: { fields: { space: null } },
      },
    });
    expect(await space(note)).toBe('project');
    await store.commitChange({
      change: {
        kind: 'unlink',
        fromId: project,
        toId: note,
        linkType: 'contains',
        reason: 'Not project work',
      },
    });
    expect(await space(note)).toBe('knowledge');
    await store.addHub({ id: project });
    expect(await space(project)).toBe('knowledge');
  });

  it('combines with the other filters and refuses unknown spaces', async () => {
    const store = new LocalMemoryStore(kind.make());
    const hub = await create(store, 'note', 'Company', { tags: ['brand'] });
    await store.addHub({ id: hub });
    await create(store, 'note', 'Voice', { tags: ['brand'] });
    const project = await create(store, 'project', 'Launch');
    await create(store, 'note', 'Draft', { tags: ['brand'], parentProjectId: project });
    const old = await create(store, 'note', 'Old voice', { tags: ['brand'] });
    await store.commitChange({ change: { kind: 'archive', id: old, reason: 'Old' } });

    expect(await titlesIn(store, { space: 'knowledge', tag: 'brand' })).toEqual([
      'Company',
      'Voice',
    ]);
    expect(await titlesIn(store, { space: 'knowledge', hub: 'exclude' })).toEqual(['Voice']);
    expect(await titlesIn(store, { space: 'project', hub: 'only' })).toEqual([]);
    expect(await titlesIn(store, { space: 'knowledge', includeArchived: true })).toContain(
      'Old voice',
    );
    expect(await titlesIn(store, { space: 'knowledge', type: 'project' })).toEqual([]);
    expect((await store.getSummary({ space: 'knowledge', hub: 'exclude' })).total).toBe(1);
    expect((await store.getSummary({ space: 'knowledge', hub: 'only' })).total).toBe(1);
    expect((await store.getSummary({ space: 'knowledge', includeArchived: true })).total).toBe(3);

    for (const space of ['files', '', 1, null]) {
      const wrong = { space } as unknown as MemorySearchOptions;
      for (const call of [store.search(wrong), store.getSummary(wrong as never)]) {
        expect((await expectMemoryError(call, 'validation_failed')).details.field).toBe('space');
      }
    }
    for (const change of [
      { type: 'note', fields: { space: 'files' } },
      { type: 'task', fields: { space: 'knowledge' } },
    ] as const) {
      await expectMemoryError(
        store.commitChange({ change: { kind: 'create', title: 'Wrong', ...change } }),
        'validation_failed',
      );
    }
  });

  it('leaves results as they were when space is omitted', async () => {
    const store = new LocalMemoryStore(kind.make());
    const project = await create(store, 'project', 'Launch');
    await create(store, 'note', 'Inside', { parentProjectId: project });
    await create(store, 'note', 'Loose');
    const result = await store.search();
    expect(result.items.map((hit) => hit.record.title)).toEqual(['Loose', 'Inside', 'Launch']);
    for (const hit of result.items) {
      expect(Object.keys(hit).sort()).toEqual(['isCompanyHub', 'rank', 'record', 'sprint']);
      expect(hit.record.fields).toEqual({});
    }
    const tool = await callMemoryTool(store, 'read', { action: 'search' });
    if (!tool.ok) throw new Error(tool.error.message);
    for (const item of tool.payload.items as object[]) expect(item).not.toHaveProperty('space');
    expect((await store.getSummary()).total).toBe(3);
  });
});

/** The in-memory backend with a `findRecords`, like a backend on a database. */
class FindingBackend extends InMemoryBackend {
  calls = 0;
  findRecords(workspaceId: string, find: Parameters<NonNullable<MemoryBackend['findRecords']>>[1]) {
    this.calls += 1;
    const children = new Set(
      this.listLinks(workspaceId, { linkType: 'contains' })
        .filter((link) => link.fromId === find.filter.parentId)
        .map((link) => link.toId),
    );
    return this.listRecords(workspaceId, { includeArchived: true })
      .filter(recordFilterPredicate(find.filter, children))
      .sort((x, y) => compareRecordSortKeys(find.sort, recordSortKey(x), recordSortKey(y)))
      .filter(
        (record) =>
          !find.after || compareRecordSortKeys(find.sort, recordSortKey(record), find.after) > 0,
      )
      .slice(0, find.limit);
  }
}

describe('spaces on a backend with findRecords', () => {
  it('fills pages across batches the filter empties', async () => {
    const backend = new FindingBackend();
    const store = new LocalMemoryStore(backend);
    const expected: string[] = [];
    // Three notes, each older than a run of tasks longer than one batch.
    for (let run = 0; run < 3; run += 1) {
      expected.unshift(await create(store, 'note', `Page ${run}`));
      for (let start = 0; start < 250; start += 50) {
        await store.commitBatch({
          operations: Array.from({ length: 50 }, (_, index) => ({
            action: 'create' as const,
            change: { kind: 'create' as const, type: 'task' as const, title: `T${start + index}` },
          })),
        });
      }
    }
    backend.calls = 0;
    const first = await store.search({ space: 'knowledge', limit: 2 });
    expect(first.items.map((hit) => hit.record.id)).toEqual(expected.slice(0, 2));
    expect(backend.calls).toBeGreaterThan(1);
    const second = await store.search({ space: 'knowledge', limit: 2, cursor: first.nextCursor });
    expect(second.items.map((hit) => hit.record.id)).toEqual(expected.slice(2));
    expect(second.nextCursor).toBeNull();
    // Without space the backend is asked once, exactly as before.
    backend.calls = 0;
    await store.search({ limit: 2 });
    expect(backend.calls).toBe(1);
  });
});

describe.each(BACKENDS)('hub index ($name)', (kind) => {
  const read = async (store: MemoryStore, args: Record<string, unknown>) =>
    callMemoryTool(store, 'read', { action: 'hub_index', ...args });

  it('returns the documented payload and markdown', async () => {
    const store = new LocalMemoryStore(kind.make(), {
      webBaseUrl: 'https://unisoul.example',
      now: testClock().now,
    });
    const hub = await create(store, 'note', 'Company', { body: '# Us\n\nWho we *are*.' });
    const pricing = await create(store, 'note', 'Pricing [2026]', {
      body: 'Three **plans**.',
      tags: ['sales'],
    });
    const other = await create(store, 'note', 'Product');
    await store.addHub({ id: hub, slug: 'company' });
    await store.addHub({ id: other });
    await relate(store, hub, pricing);
    await relate(store, other, hub);

    const result = await read(store, { id: 1, markdown: true });
    if (!result.ok) throw new Error(result.error.message);
    const links = { inbound: 1, outbound: 1, total: 1 };
    const page = (id: string, section: string) =>
      `https://unisoul.example/my-anything/${section}/${id}`;
    expect(result.payload).toEqual({
      action: 'hub_index',
      hub: {
        id: hub,
        ref: '#1',
        type: 'note',
        title: 'Company',
        slug: 'company',
        excerpt: 'Us Who we are.',
        url: page(hub, 'knowledge'),
        updated_at: expect.any(String),
        archived: false,
        links: { inbound: 2, outbound: 2, total: 2 },
        company_hub: expect.objectContaining({ record_id: hub, slug: 'company' }),
      },
      totals: { pages: 2, topics: 1, untagged: 1, other_linked: 0 },
      by_type: [
        {
          type: 'note',
          count: 2,
          pages: [
            {
              id: pricing,
              ref: '#2',
              type: 'note',
              title: 'Pricing [2026]',
              status: 'active',
              tags: ['sales'],
              excerpt: 'Three plans.',
              url: page(pricing, 'memory'),
              updated_at: expect.any(String),
              archived: false,
              is_company_hub: false,
              links,
            },
            expect.objectContaining({
              id: other,
              is_company_hub: true,
              url: page(other, 'knowledge'),
            }),
          ],
        },
      ],
      by_topic: [
        {
          topic: 'sales',
          count: 1,
          pages: [{ id: pricing, ref: '#2', type: 'note', title: 'Pricing [2026]' }],
        },
        {
          topic: null,
          count: 1,
          pages: [{ id: other, ref: '#3', type: 'note', title: 'Product' }],
        },
      ],
      updated_at: expect.any(String),
      truncated: false,
      markdown: [
        '# Company',
        '',
        '2 pages · 1 topic · updated 2026-12-01',
        '',
        '## Notes (2)',
        '',
        `- [Pricing \\[2026\\]](${page(pricing, 'memory')}) (#2): Three plans.`,
        `- [Product](${page(other, 'knowledge')}) (#3)`,
        '',
        '## Topics',
        '',
        '### sales (1)',
        '',
        `- [Pricing \\[2026\\]](${page(pricing, 'memory')}) (#2)`,
        '',
        '### Untagged (1)',
        '',
        `- [Product](${page(other, 'knowledge')}) (#3)`,
        '',
      ].join('\n'),
    });
    const plain = await read(store, { id: hub });
    expect(plain.ok && plain.payload).not.toHaveProperty('markdown');
  });

  it('is empty for a hub with no pages, and refuses other records', async () => {
    const store = new LocalMemoryStore(kind.make());
    const hub = await create(store, 'note', 'Company');
    const plain = await create(store, 'note', 'Plain');
    await store.addHub({ id: hub });
    const index = await store.getHubIndex(hub);
    expect(index).toMatchObject({ byType: [], byTopic: [], updatedAt: null, truncated: false });
    expect(hubIndexMarkdown(index)).toBe(
      '# Company\n\n0 pages · 0 topics\n\nNo Knowledge pages are linked to this hub yet.\n',
    );
    expect(await read(store, { id: plain })).toMatchObject({
      ok: false,
      error: {
        code: 'validation_failed',
        message: 'The note "Plain" is not a Knowledge Hub, so it has no index.',
        details: { field: 'id' },
      },
    });
    expect(await read(store, {})).toMatchObject({ ok: false, error: { details: { field: 'id' } } });
    expect(await read(store, { id: 99 })).toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('hides archived hubs unless asked, and drops removed links', async () => {
    const store = new LocalMemoryStore(kind.make());
    const hub = await create(store, 'note', 'Company');
    const page = await create(store, 'note', 'Page');
    await store.addHub({ id: hub });
    await relate(store, hub, page);
    await store.commitChange({ change: { kind: 'archive', id: hub, reason: 'Old' } });
    await expectMemoryError(store.getHubIndex(hub), 'record_archived');
    expect((await store.getHubIndex(hub, { includeArchived: true })).totals.pages).toBe(1);
    await store.commitChange({ change: { kind: 'unarchive', id: hub, reason: 'Back' } });
    await store.commitChange({
      change: { kind: 'unlink', fromId: hub, toId: page, linkType: 'related_to', reason: 'No' },
    });
    expect((await store.getHubIndex(hub)).totals.pages).toBe(0);
  });

  it('stays inside its workspace', async () => {
    const h = harness(kind.make());
    const mine = await h.make(a, 'note', 'Mine');
    const theirs = await h.make(b, 'note', 'Theirs');
    const page = await h.make(a, 'note', 'My page');
    await h.store.addHub({ id: mine.id }, a);
    await h.store.addHub({ id: theirs.id }, b);
    await h.commit(a, { kind: 'link', fromId: mine.id, toId: page.id, linkType: 'related_to' });
    const index = await h.store.getHubIndex(mine.id, {}, a);
    expect(index.byType[0]!.pages.map((entry) => entry.title)).toEqual(['My page']);
    expect((await h.store.getHubIndex(theirs.id, {}, b)).totals.pages).toBe(0);
    await expectMemoryError(h.store.getHubIndex(mine.id, {}, b), 'not_found');
  });
});

describe('hub index size', () => {
  it('lists the newest pages up to the cap and counts them all', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    const hub = await create(store, 'note', 'Company');
    await store.addHub({ id: hub });
    const total = HUB_INDEX_PAGES_MAX + 10;
    for (let start = 0; start < total; start += 50) {
      const operations = Array.from({ length: Math.min(50, total - start) }, (_, index) => [
        {
          action: 'create' as const,
          clientRef: `p${index}`,
          change: {
            kind: 'create' as const,
            type: 'note' as const,
            title: `P${start + index}`,
            tags: ['all'],
          },
        },
        {
          action: 'link' as const,
          change: {
            kind: 'link' as const,
            fromId: hub,
            toId: `@p${index}`,
            linkType: 'related_to' as const,
          },
        },
      ]).flat();
      await store.commitBatch({ operations });
    }
    const index = await store.getHubIndex(hub);
    expect(index.truncated).toBe(true);
    expect(index.totals.pages).toBe(total);
    expect(index.byType[0]!.count).toBe(total);
    expect(index.byTopic[0]!.count).toBe(total);
    const listed = index.byType[0]!.pages.map((page) => page.title);
    expect(listed).toHaveLength(HUB_INDEX_PAGES_MAX);
    expect(listed).not.toContain('P0');
    expect(listed).toContain(`P${total - 1}`);
    expect(hubIndexMarkdown(index)).toContain('Only the most recently updated pages are listed.');
  });
});
