import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryBackend,
  KNOWLEDGE_HUB_EXCERPT_CHARS,
  KNOWLEDGE_HUB_LINKS_MAX,
  LocalMemoryStore,
  MEMORY_BATCH_ACTIONS,
  MEMORY_LIMITS,
  MEMORY_SQLITE_SCHEMA_VERSION,
  MEMORY_WRITE_ACTION_ARGS,
  SqliteMemoryStore,
  WORKSPACE_CONTEXT_URI,
  callMemoryTool,
  knowledgeHubExcerpt,
  listKnowledgeHubs,
  memoryToolDefinitions,
  workspaceContextMarkdown,
  type MemoryBackend,
  type MemoryStore,
  type MemoryToolKind,
} from '../src/index.js';
import {
  BACKENDS,
  expectMemoryError,
  fixtureA as a,
  fixtureB as b,
  harness,
  tempDir,
} from './helpers.js';

async function note(store: MemoryStore, title: string, body = ''): Promise<string> {
  return (await store.commitChange({ change: { kind: 'create', type: 'note', title, body } }))
    .record.id;
}

const titles = async (store: MemoryStore): Promise<string[]> =>
  (await store.listHubs()).map((entry) => entry.record.title);

describe.each(BACKENDS)('Knowledge Hubs ($name)', (kind) => {
  const open = () => new LocalMemoryStore(kind.make());

  it('keeps several hubs per workspace, in display order then time added', async () => {
    const store = open();
    const company = await note(store, 'Company');
    const product = await note(store, 'Product');
    const brand = await note(store, 'Brand');
    expect(await store.listHubs()).toEqual([]);

    const first = await store.addHub({ id: company, slug: 'company' });
    expect(first.created).toBe(true);
    expect(first.hub).toMatchObject({
      recordId: company,
      slug: 'company',
      displayOrder: 0,
      addedByName: 'Agent',
    });
    expect(first.record.ref).toBe('#1');
    expect((await store.addHub({ id: '#2' })).hub.displayOrder).toBe(1);
    expect((await store.addHub({ id: '3' })).hub.displayOrder).toBe(2);
    expect(await titles(store)).toEqual(['Company', 'Product', 'Brand']);

    // The same order: the hub added first lists first.
    await store.addHub({ id: brand, displayOrder: 1 });
    expect(await titles(store)).toEqual(['Company', 'Product', 'Brand']);
    await store.addHub({ id: brand, displayOrder: 0 });
    await store.addHub({ id: company, displayOrder: 4 });
    expect(await titles(store)).toEqual(['Brand', 'Product', 'Company']);
    expect(product).toBeTruthy();
  });

  it('updates the slug and order of a hub that is added again', async () => {
    const store = open();
    const company = await note(store, 'Company');
    const added = await store.addHub({ id: company, slug: 'company', displayOrder: 3 });

    const again = await store.addHub({ id: company });
    expect(again.created).toBe(false);
    expect(again.hub).toMatchObject({ slug: 'company', displayOrder: 3 });
    expect(again.hub.addedAt.getTime()).toBe(added.hub.addedAt.getTime());

    const renamed = await store.addHub({ id: company, slug: 'about-us', displayOrder: 0 });
    expect(renamed.hub).toMatchObject({ slug: 'about-us', displayOrder: 0 });
    expect((await store.addHub({ id: company, slug: null })).hub.slug).toBeNull();
    expect(await store.listHubs()).toHaveLength(1);
  });

  it('checks the arguments', async () => {
    const store = open();
    const company = await note(store, 'Company');
    const product = await note(store, 'Product');
    await store.addHub({ id: company, slug: 'company' });

    const taken = await expectMemoryError(
      store.addHub({ id: product, slug: 'company' }),
      'validation_failed',
    );
    expect(taken.details.field).toBe('slug');
    expect(taken.message).toContain('Knowledge Hub');
    for (const slug of ['Company', 'two words', '-x', 'x'.repeat(MEMORY_LIMITS.hubSlugMax + 1)]) {
      await expectMemoryError(store.addHub({ id: product, slug }), 'validation_failed');
    }
    for (const displayOrder of [-1, 1.5, '2' as unknown as number]) {
      await expectMemoryError(store.addHub({ id: product, displayOrder }), 'validation_failed');
    }
    await expectMemoryError(
      store.addHub({ id: '99999999-9999-4999-8999-999999999999' }),
      'not_found',
    );
    await expectMemoryError(store.addHub({ id: '#404' }), 'not_found');
    await expectMemoryError(
      store.addHub({ id: undefined as unknown as string }),
      'validation_failed',
    );
    await expectMemoryError(
      store.listHubs({ includeArchived: 'yes' as unknown as boolean }),
      'validation_failed',
    );
    // Nothing was saved by the refused calls.
    expect(await titles(store)).toEqual(['Company']);
  });

  it('removes a hub and leaves the record alone', async () => {
    const store = open();
    const company = await note(store, 'Company', 'Who we are.');
    const product = await note(store, 'Product');
    await store.addHub({ id: company });
    await store.addHub({ id: product });

    const removed = await store.removeHub({ id: company });
    expect(removed.removed).toBe(true);
    expect(removed.record.id).toBe(company);
    expect(await titles(store)).toEqual(['Product']);
    const found = await store.getRecord(company);
    expect(found.record).toMatchObject({ body: 'Who we are.', revision: 1, archivedAt: null });
    expect(found.hub).toBeNull();

    const again = await expectMemoryError(store.removeHub({ id: company }), 'validation_failed');
    expect(again.message).toContain('is not a Knowledge Hub');
    await expectMemoryError(store.removeHub({ id: '#404' }), 'not_found');

    // Added back, it goes last again.
    expect((await store.addHub({ id: company })).hub.displayOrder).toBe(2);
    expect(await titles(store)).toEqual(['Product', 'Company']);
  });

  it('refuses archived records and hides an archived hub until it is unarchived', async () => {
    const store = open();
    const company = await note(store, 'Company');
    const old = await note(store, 'Old notes');
    await store.commitChange({ change: { kind: 'archive', id: old, reason: 'Stale' } });
    await expectMemoryError(store.addHub({ id: old }), 'record_archived');

    await store.addHub({ id: company, slug: 'company' });
    await store.commitChange({ change: { kind: 'archive', id: company, reason: 'Rewrite' } });
    expect(await store.listHubs()).toEqual([]);
    expect((await store.listHubs({ includeArchived: true })).map((e) => e.record.id)).toEqual([
      company,
    ]);
    // The entry is kept, so get still says it is a hub.
    expect((await store.getRecord(company)).hub?.slug).toBe('company');
    // An archived hub cannot be changed, and its slug stays taken.
    await expectMemoryError(store.addHub({ id: company, displayOrder: 2 }), 'record_archived');
    const other = await note(store, 'Other');
    await expectMemoryError(store.addHub({ id: other, slug: 'company' }), 'validation_failed');

    await store.commitChange({ change: { kind: 'unarchive', id: company, reason: 'Back' } });
    expect((await store.listHubs()).map((entry) => entry.hub.slug)).toEqual(['company']);

    // An archived hub can still be removed.
    await store.commitChange({ change: { kind: 'archive', id: company, reason: 'Gone' } });
    await store.removeHub({ id: company });
    expect(await store.listHubs({ includeArchived: true })).toEqual([]);
  });

  it('says whether a record is a hub on get', async () => {
    const store = open();
    const company = await note(store, 'Company');
    const plain = await note(store, 'Plain');
    await store.addHub({ id: company, slug: 'company' });
    expect((await store.getRecord(company)).hub).toMatchObject({ recordId: company });
    expect((await store.getRecord(plain)).hub).toBeNull();
  });

  it('keeps hubs inside their workspace', async () => {
    const { store, make } = harness(kind.make());
    const mine = await make(a, 'note', 'Ours');
    const theirs = await make(b, 'note', 'Theirs');
    await store.addHub({ id: mine.id, slug: 'company' }, a);
    await store.addHub({ id: theirs.id, slug: 'company' }, b);
    expect((await store.listHubs({}, a)).map((entry) => entry.record.id)).toEqual([mine.id]);
    expect((await store.listHubs({}, b)).map((entry) => entry.record.id)).toEqual([theirs.id]);
    expect((await store.listHubs({}, b))[0]!.hub.addedByAgentConnectionId).toBe(
      b.actor.agentConnectionId,
    );
    await expectMemoryError(store.addHub({ id: theirs.id }, a), 'not_found');
    await expectMemoryError(store.removeHub({ id: theirs.id }, a), 'not_found');
  });

  it('caps the number of hubs in a workspace', async () => {
    const store = open();
    for (let index = 0; index < MEMORY_LIMITS.hubsMax; index += 1) {
      await store.addHub({ id: await note(store, `Hub ${index}`) });
    }
    const extra = await note(store, 'One too many');
    const error = await expectMemoryError(store.addHub({ id: extra }), 'validation_failed');
    expect(error.message).toContain(`${MEMORY_LIMITS.hubsMax} Knowledge Hubs`);
    // An existing hub can still be changed at the cap.
    await store.addHub({ id: '#1', slug: 'first' });
  });

  it('runs hub writes in a batch, with client refs, all or nothing', async () => {
    const store = open();
    expect(MEMORY_BATCH_ACTIONS).toEqual(
      expect.arrayContaining(['add_company_hub', 'remove_company_hub']),
    );
    const result = await store.commitBatch({
      operations: [
        {
          action: 'create',
          clientRef: 'hub',
          change: { kind: 'create', type: 'note', title: 'Company' },
        },
        {
          action: 'create',
          clientRef: 'old',
          change: { kind: 'create', type: 'note', title: 'Old hub' },
        },
        { action: 'add_company_hub', input: { id: '@old' } },
        { action: 'add_company_hub', input: { id: '@hub', slug: 'company', displayOrder: 0 } },
        { action: 'remove_company_hub', input: { id: '@old' } },
      ],
    });
    expect(result.results.every((item) => item.ok)).toBe(true);
    expect(await titles(store)).toEqual(['Company']);

    const product = await note(store, 'Product');
    const failed = await expectMemoryError(
      store.commitBatch({
        operations: [
          { action: 'add_company_hub', input: { id: product } },
          { action: 'add_company_hub', input: { id: product, slug: 'company' } },
        ],
      }),
      'validation_failed',
    );
    expect(failed.details.index).toBe(1);
    expect(await titles(store)).toEqual(['Company']);

    const loose = await store.commitBatch({
      atomic: false,
      operations: [
        { action: 'remove_company_hub', input: { id: product } },
        { action: 'add_company_hub', input: { id: product } },
      ],
    });
    expect(loose.results.map((item) => item.ok)).toEqual([false, true]);
    expect(await titles(store)).toEqual(['Company', 'Product']);
  });

  it('asks the host before a hub write', async () => {
    const seen: string[] = [];
    const store = new LocalMemoryStore(kind.make(), {
      authorizeWrite: (_workspaceId, actor) => {
        seen.push(actor.name);
        if (actor.name === 'Viewer') throw new Error('read only');
      },
    });
    const company = await note(store, 'Company');
    await expect(store.addHub({ id: company }, { actor: { name: 'Viewer' } })).rejects.toThrow(
      'read only',
    );
    await store.addHub({ id: company }, { actor: { name: 'Editor' } });
    await expect(store.removeHub({ id: company }, { actor: { name: 'Viewer' } })).rejects.toThrow(
      'read only',
    );
    expect(seen).toEqual(['Agent', 'Viewer', 'Editor', 'Viewer']);
    expect((await store.listHubs())[0]!.hub.addedByName).toBe('Editor');
  });
});

describe.each(BACKENDS)('Knowledge Hub urls and search flags ($name)', (kind) => {
  const base = 'https://unisoul.example';
  const knowledge = (id: string) => `${base}/my-anything/knowledge/${id}`;
  const memory = (id: string) => `${base}/my-anything/memory/${id}`;

  it('gives hubs the knowledge url on get, search, links, hub lists and hub writes', async () => {
    const store = new LocalMemoryStore(kind.make(), { webBaseUrl: base });
    const company = await note(store, 'Company');
    const plain = await note(store, 'Plain');
    await store.commitChange({
      change: { kind: 'link', fromId: plain, toId: company, linkType: 'related_to', reason: 'x' },
    });
    expect((await store.getRecord(company)).record.url).toBe(memory(company));

    expect((await store.addHub({ id: company })).record.url).toBe(knowledge(company));
    const hub = await store.getRecord(company);
    expect(hub.record.url).toBe(knowledge(company));
    expect(hub.linksOut[0]!.other.url).toBe(memory(plain));
    const other = await store.getRecord(plain);
    expect(other.record.url).toBe(memory(plain));
    expect(other.linksOut[0]!.other.url).toBe(knowledge(company));
    expect((await store.listHubs())[0]!.record.url).toBe(knowledge(company));
    expect((await listKnowledgeHubs(store)).company_hub?.url).toBe(knowledge(company));
    expect(await workspaceContextMarkdown(store)).toContain(knowledge(company));

    const archived = await store.commitChange({
      change: { kind: 'archive', id: company, reason: 'Old' },
    });
    expect(archived.record.url).toBe(knowledge(company));
    const items = (await store.search({ includeArchived: true })).items;
    expect(Object.fromEntries(items.map((item) => [item.record.url, item.isCompanyHub]))).toEqual({
      [knowledge(company)]: true,
      [memory(plain)]: false,
    });

    expect((await store.removeHub({ id: company })).record.url).toBe(memory(company));
  });

  it('flags hub tasks on a board and keeps project sprint urls', async () => {
    const store = new LocalMemoryStore(kind.make(), { webBaseUrl: base });
    const create = async (type: 'project' | 'task', title: string, parentProjectId?: string) =>
      (await store.commitChange({ change: { kind: 'create', type, title, parentProjectId } }))
        .record.id;
    const project = await create('project', 'Launch');
    const task = await create('task', 'Guide', project);
    const sprint = await store.createSprint({ projectId: project, name: 'One' });
    await store.assignSprint({ taskIds: [task], sprintId: sprint.id });
    await store.addHub({ id: project });
    await store.addHub({ id: task });
    const detail = await store.getSprint({ sprintId: sprint.id });
    expect(detail.tasks[0]!.url).toBe(knowledge(task));
    expect(detail.sprint.url).toBe(`${memory(project)}?sprint=one`);
    const board = await store.getBoard({ sprintId: sprint.id });
    expect(board.columns.flatMap((column) => column.tasks)[0]!.task.url).toBe(knowledge(task));
  });

  it('sets no url without a web base url, and loads hubs once per search', async () => {
    const backend = kind.make();
    const store = new LocalMemoryStore(backend);
    for (const title of ['One', 'Two', 'Three']) await note(store, title);
    await store.addHub({ id: '#1' });
    const listHubs = vi.spyOn(backend, 'listHubs');
    const getHub = vi.spyOn(backend, 'getHub');
    const items = (await store.search()).items;
    expect(items.map((item) => item.isCompanyHub)).toEqual([false, false, true]);
    expect(items.every((item) => item.record.url === undefined)).toBe(true);
    expect(listHubs).toHaveBeenCalledTimes(1);
    expect(getHub).not.toHaveBeenCalled();
  });
});

describe('Knowledge Hubs on a backend without hub storage', () => {
  function bare(): MemoryBackend {
    const inner = new InMemoryBackend();
    const hidden = ['getHub', 'upsertHub', 'deleteHub', 'listHubs'];
    const strip = (backend: MemoryBackend): MemoryBackend =>
      new Proxy(backend, {
        get(target, property) {
          if (hidden.includes(String(property))) return undefined;
          if (property === 'transaction') {
            return <T>(workspaceId: string, fn: (tx: MemoryBackend) => Promise<T>) =>
              target.transaction(workspaceId, (tx) => fn(strip(tx)));
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });
    return strip(inner);
  }

  it('has no hubs and refuses hub writes, and everything else works', async () => {
    const store = new LocalMemoryStore(bare());
    const id = await note(store, 'Company');
    expect(await store.listHubs()).toEqual([]);
    expect((await store.getRecord(id)).hub).toBeNull();
    expect((await store.search({ hub: 'exclude' })).items[0]).toMatchObject({
      isCompanyHub: false,
    });
    expect((await store.search({ hub: 'only' })).items).toEqual([]);
    expect((await store.getSummary({ hub: 'exclude' })).total).toBe(1);
    expect((await store.getSummary({ hub: 'only' })).total).toBe(0);
    const error = await expectMemoryError(store.addHub({ id }), 'validation_failed');
    expect(error.message).toBe('This store does not support Knowledge Hubs yet.');
    await expectMemoryError(store.removeHub({ id }), 'validation_failed');
    expect(await listKnowledgeHubs(store)).toMatchObject({ company_hubs: [], company_hub: null });
  });
});

describe('knowledgeHubExcerpt', () => {
  it('turns Markdown into plain text', () => {
    expect(
      knowledgeHubExcerpt(
        [
          '# About **Acme**',
          '',
          '> We make _anvils_ and `rockets`.',
          '',
          '- [Pricing](https://acme.example/pricing)',
          '1. ![logo](https://acme.example/logo.png) Since 1949',
          '',
          '```',
          'snake_case stays',
          '```',
          '<b>Bold</b> | cell',
        ].join('\n'),
      ),
    ).toBe(
      'About Acme We make anvils and rockets. Pricing logo Since 1949 snake_case stays Bold cell',
    );
    expect(knowledgeHubExcerpt('')).toBe('');
  });

  it('cuts at a word boundary with an ellipsis', () => {
    const excerpt = knowledgeHubExcerpt('word '.repeat(200));
    expect(excerpt.length).toBeLessThanOrEqual(KNOWLEDGE_HUB_EXCERPT_CHARS + 1);
    expect(excerpt.endsWith('word…')).toBe(true);
    expect(knowledgeHubExcerpt('x'.repeat(50), 10)).toBe(`${'x'.repeat(10)}…`);
  });
});

describe('listKnowledgeHubs', () => {
  it('returns a hint and no hubs for an empty workspace', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    expect(await listKnowledgeHubs(store, { writeTool: 'aa__memory_write' })).toEqual({
      company_hubs: [],
      company_hub: null,
      hint: expect.stringContaining('aa__memory_write with action=add_company_hub'),
    });
    const { hint } = await listKnowledgeHubs(store);
    expect(hint).toContain('memory_write with action=add_company_hub');
    expect(hint).toContain('Knowledge Hub');
  });

  it('summarises each hub with an excerpt, its url and its linked records', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend(), {
      webBaseUrl: 'https://unisoul.example',
    });
    const project = (
      await store.commitChange({
        change: { kind: 'create', type: 'project', title: 'Launch', key: 'LCH' },
      })
    ).record.id;
    const company = (
      await store.commitChange({
        change: {
          kind: 'create',
          type: 'note',
          title: 'Company',
          body: `# Acme\n\n${'We make anvils. '.repeat(60)}`,
          parentProjectId: project,
        },
      })
    ).record.id;
    const brand = await note(store, 'Brand voice', 'Plain and direct.');
    const gone = await note(store, 'Retired page');
    const link = (toId: string) =>
      store.commitChange({
        change: { kind: 'link', fromId: company, toId, linkType: 'related_to' },
      });
    await link(brand);
    await link(gone);
    await store.commitChange({ change: { kind: 'archive', id: gone, reason: 'Old' } });
    await store.addHub({ id: brand });
    await store.addHub({ id: company, slug: 'company', displayOrder: 0 });
    await store.addHub({ id: brand, displayOrder: 1 });

    const summary = await listKnowledgeHubs(store);
    expect(summary.hint).toBeUndefined();
    expect(summary.company_hubs.map((hub) => hub.title)).toEqual(['Company', 'Brand voice']);
    expect(summary.company_hub).toBe(summary.company_hubs[0]);
    const [first, second] = summary.company_hubs;
    expect(first).toMatchObject({
      ref: 'LCH-2',
      id: company,
      title: 'Company',
      slug: 'company',
      url: `https://unisoul.example/my-anything/knowledge/${company}`,
    });
    expect(first!.excerpt.startsWith('Acme We make anvils.')).toBe(true);
    expect(first!.excerpt.length).toBeLessThanOrEqual(KNOWLEDGE_HUB_EXCERPT_CHARS + 1);
    // The related note once (related_to shows in both directions), then the parent project.
    expect(first!.links).toEqual([
      { ref: '#3', type: 'note', title: 'Brand voice' },
      { ref: '#1', type: 'project', title: 'Launch' },
    ]);
    expect(second).toEqual({
      ref: '#3',
      id: brand,
      title: 'Brand voice',
      excerpt: 'Plain and direct.',
      url: `https://unisoul.example/my-anything/knowledge/${brand}`,
      links: [{ ref: 'LCH-2', type: 'note', title: 'Company' }],
    });
    // Nothing about who wrote what.
    expect(JSON.stringify(summary)).not.toMatch(/agent|user_id|added_by/i);
  });

  it('lists at most 15 linked records and has no url without a web base', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    const hub = await note(store, 'Company');
    for (let index = 0; index < KNOWLEDGE_HUB_LINKS_MAX + 3; index += 1) {
      await store.commitChange({
        change: {
          kind: 'link',
          fromId: hub,
          toId: await note(store, `Doc ${index}`),
          linkType: 'related_to',
        },
      });
    }
    await store.addHub({ id: hub });
    const [summary] = (await listKnowledgeHubs(store)).company_hubs;
    expect(summary!.url).toBeNull();
    expect(summary!.links).toHaveLength(KNOWLEDGE_HUB_LINKS_MAX);
    expect(summary!.links[0]).toEqual({ ref: '#2', type: 'note', title: 'Doc 0' });
    expect(summary!.links_truncated).toBe(true);
    expect((await listKnowledgeHubs(store, { linksMax: 2 })).company_hubs[0]!.links).toHaveLength(
      2,
    );
  });
});

describe('workspaceContextMarkdown', () => {
  it('explains how to add a hub when there is none', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    const text = await workspaceContextMarkdown(store, { writeTool: 'unisoul_memory_write' });
    expect(text.startsWith('# Workspace context\n')).toBe(true);
    expect(text).toContain('No Knowledge Hub is set for this workspace yet.');
    expect(text).toContain('unisoul_memory_write with action=add_company_hub');
    expect(text).not.toMatch(/undefined|null/);
    expect(WORKSPACE_CONTEXT_URI).toBe('unisoul://workspace/context');
  });

  it('includes the full body of a single hub', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    const body = `## Who we are\n\n${'Acme makes anvils. '.repeat(40)}\n\n## Voice\n\nPlain.`;
    const hub = await note(store, 'Company', body);
    const doc = await note(store, 'Pricing');
    await store.commitChange({
      change: { kind: 'link', fromId: hub, toId: doc, linkType: 'related_to' },
    });
    await store.addHub({ id: hub, slug: 'company' });
    const text = await workspaceContextMarkdown(store);
    expect(text).toContain('This workspace has one Knowledge Hub.');
    expect(text).toContain('## Company\n\nKnowledge Hub #1 · slug company\n');
    expect(text).toContain(body.trim());
    expect(text).toContain('Linked records:\n\n- #2 (note) Pricing\n');
    expect(text).not.toContain('Full text:');
  });

  it('lists several hubs with excerpts and the read call for each', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend(), {
      webBaseUrl: 'https://unisoul.example',
    });
    const long = 'Unisoul connects Agents. '.repeat(40);
    const unisoul = await note(store, 'Unisoul', long);
    const braiv = await note(store, 'Braiv', 'Video for teams.');
    await store.addHub({ id: braiv, displayOrder: 5 });
    await store.addHub({ id: unisoul, displayOrder: 0 });
    const text = await workspaceContextMarkdown(store, { readTool: 'unisoul_memory' });
    expect(text).toContain('This workspace has 2 Knowledge Hubs.');
    expect(text.indexOf('## Unisoul')).toBeLessThan(text.indexOf('## Braiv'));
    expect(text).toContain(
      `Knowledge Hub #1 · https://unisoul.example/my-anything/knowledge/${unisoul}`,
    );
    expect(text).toContain('Full text: unisoul_memory action=get id=#1');
    expect(text).toContain('Video for teams.');
    expect(text).not.toContain(long.trim());
  });
});

describe('Knowledge Hub tool actions', () => {
  const run = async (store: MemoryStore, kind: MemoryToolKind, args: Record<string, unknown>) =>
    callMemoryTool(store, kind, args, { names: { read: 'memory', write: 'memory_write' } });
  const ok = async (store: MemoryStore, kind: MemoryToolKind, args: Record<string, unknown>) => {
    const result = await run(store, kind, args);
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    return result.payload;
  };

  it('describes the actions and their arguments', () => {
    const [read, write] = memoryToolDefinitions();
    expect(MEMORY_WRITE_ACTION_ARGS.add_company_hub).toEqual(['id', 'slug', 'display_order']);
    expect(MEMORY_WRITE_ACTION_ARGS.remove_company_hub).toEqual(['id']);
    const writeSchema = write!.inputSchema as {
      properties: Record<string, { enum?: string[]; items?: { properties: never } }>;
    };
    expect(writeSchema.properties.action!.enum).toEqual(
      expect.arrayContaining(['add_company_hub', 'remove_company_hub']),
    );
    expect(writeSchema.properties.display_order).toBeDefined();
    expect(write!.description).toContain('add_company_hub: id; remove_company_hub: id');
    expect(write!.description).toContain('Knowledge Hubs: add_company_hub');
    const readSchema = read!.inputSchema as { properties: Record<string, { enum?: string[] }> };
    expect(readSchema.properties.action!.enum).toContain('hubs');
    expect(read!.description).toContain('action=hubs');
    expect(read!.description).toContain('is_company_hub');
  });

  it('adds, lists, reads and removes hubs', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    const company = await note(store, 'Company', 'Who we are.');
    await note(store, 'Product', 'What we sell.');

    expect(await ok(store, 'read', { action: 'hubs' })).toEqual({
      action: 'hubs',
      company_hubs: [],
      company_hub: null,
      hint: expect.stringContaining('memory_write with action=add_company_hub'),
      active_projects: [],
      current_sprints: [],
    });

    const added = await ok(store, 'write', {
      action: 'add_company_hub',
      id: company,
      slug: 'company',
    });
    expect(added).toEqual({
      action: 'add_company_hub',
      created: true,
      company_hub: {
        record_id: company,
        slug: 'company',
        display_order: 0,
        added_at: expect.any(String),
        added_by_name: 'Agent',
      },
      record: {
        id: company,
        number: 1,
        ref: '#1',
        type: 'note',
        title: 'Company',
        archived: false,
      },
    });
    // A number works as the id, like every other action.
    await ok(store, 'write', { action: 'add_company_hub', id: 2, display_order: 0 });
    const again = await ok(store, 'write', {
      action: 'add_company_hub',
      id: '#1',
      display_order: 1,
    });
    expect(again.created).toBe(false);

    const hubs = await ok(store, 'read', { action: 'hubs' });
    expect((hubs.company_hubs as Array<{ title: string }>).map((hub) => hub.title)).toEqual([
      'Product',
      'Company',
    ]);
    expect(hubs.company_hub).toMatchObject({ ref: '#2', excerpt: 'What we sell.' });
    expect(hubs.hint).toBeUndefined();

    const got = await ok(store, 'read', { action: 'get', id: '#1' });
    expect(got.is_company_hub).toBe(true);
    expect(got.company_hub).toMatchObject({ slug: 'company', display_order: 1 });

    expect(await ok(store, 'write', { action: 'remove_company_hub', id: '#1' })).toEqual({
      action: 'remove_company_hub',
      removed: true,
      record: {
        id: company,
        number: 1,
        ref: '#1',
        type: 'note',
        title: 'Company',
        archived: false,
      },
    });
    const after = await ok(store, 'read', { action: 'get', id: '#1' });
    expect(after.is_company_hub).toBe(false);
    expect(after).not.toHaveProperty('company_hub');
  });

  it('validates arguments like the other actions', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    const company = await note(store, 'Company');

    const missing = await run(store, 'write', { action: 'add_company_hub' });
    expect(missing).toMatchObject({
      ok: false,
      error: {
        code: 'validation_failed',
        message: 'memory_write action=add_company_hub is missing id. It needs: id.',
      },
    });
    const unknown = await run(store, 'write', {
      action: 'remove_company_hub',
      id: company,
      slug: 'x',
    });
    expect(unknown).toMatchObject({ ok: false, error: { code: 'unknown_field' } });
    expect(!unknown.ok && unknown.error.message).toContain('slug belongs to action=');
    expect(await run(store, 'read', { action: 'hubs', id: company })).toMatchObject({
      ok: false,
      error: { code: 'unknown_field' },
    });
    expect(
      await run(store, 'write', { action: 'add_company_hub', id: company, slug: 'Not A Slug' }),
    ).toMatchObject({
      ok: false,
      error: { code: 'validation_failed', details: { field: 'slug' } },
    });
    expect(
      await run(store, 'write', { action: 'add_company_hub', id: company, display_order: -1 }),
    ).toMatchObject({
      ok: false,
      error: { code: 'validation_failed', details: { field: 'display_order' } },
    });
    await store.commitChange({ change: { kind: 'archive', id: company, reason: 'Old' } });
    expect(await run(store, 'write', { action: 'add_company_hub', id: company })).toMatchObject({
      ok: false,
      error: { code: 'record_archived' },
    });
  });

  it('flags hubs on search items and filters them with hub', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    await store.addHub({ id: await note(store, 'Company') });
    await note(store, 'Plain');
    const search = async (args: Record<string, unknown> = {}) =>
      (
        (await ok(store, 'read', { action: 'search', ...args })).items as Array<
          Record<string, unknown>
        >
      ).map((item) => [item.title, item.is_company_hub]);
    expect(await search()).toEqual([
      ['Plain', false],
      ['Company', true],
    ]);
    expect(await search({ hub: 'exclude' })).toEqual([['Plain', false]]);
    expect(await search({ hub: 'only' })).toEqual([['Company', true]]);
    for (const hub of ['include', '', true]) {
      expect(await run(store, 'read', { action: 'search', hub })).toMatchObject({
        ok: false,
        error: { code: 'validation_failed', details: { field: 'hub' } },
      });
    }
    const read = memoryToolDefinitions()[0]!;
    expect(read.inputSchema).toMatchObject({
      properties: { hub: { type: 'string', enum: ['exclude', 'only'] } },
    });
  });

  it('takes hub actions inside batch', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    const result = await ok(store, 'write', {
      action: 'batch',
      operations: [
        { action: 'create', client_ref: 'hub', type: 'note', title: 'Company', body: 'Us.' },
        { action: 'create', client_ref: 'doc', type: 'note', title: 'Pricing' },
        { action: 'link', from_id: '@hub', to_id: '@doc', link_type: 'related_to' },
        { action: 'add_company_hub', id: '@hub', slug: 'company' },
        { action: 'add_company_hub', id: '@doc' },
        { action: 'remove_company_hub', id: '@doc' },
      ],
    });
    expect(result.ok).toBe(true);
    const results = result.results as Array<{ result: Record<string, unknown> }>;
    expect(results[3]!.result).toMatchObject({ action: 'add_company_hub', created: true });
    expect(results[5]!.result).toMatchObject({ action: 'remove_company_hub', removed: true });
    const hubs = await ok(store, 'read', { action: 'hubs' });
    expect(hubs.company_hubs).toEqual([
      {
        ref: '#1',
        id: expect.any(String),
        title: 'Company',
        slug: 'company',
        excerpt: 'Us.',
        url: null,
        links: [{ ref: '#2', type: 'note', title: 'Pricing' }],
      },
    ]);

    const bad = await run(store, 'write', {
      action: 'batch',
      operations: [{ action: 'add_company_hub', slug: 'x' }],
    });
    expect(bad).toMatchObject({
      ok: false,
      error: { code: 'validation_failed', details: { index: 0, missing: ['id'] } },
    });
  });
});

describe('sqlite: version 2 databases gain Knowledge Hubs in place', () => {
  it('adds the hub table, keeps the data and bumps the schema version', async () => {
    const path = join(tempDir(), 'memory.db');
    const before = new SqliteMemoryStore({ path });
    const company = await note(before, 'Company', 'Who we are.');
    const project = (
      await before.commitChange({ change: { kind: 'create', type: 'project', title: 'Launch' } })
    ).record.id;
    await before.close();

    // Version 3 only added the hub table, so dropping it gives a version 2 file.
    const db = new DatabaseSync(path);
    db.exec('DROP TABLE memory_hubs; PRAGMA user_version = 2;');
    const tables = () =>
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name);
    expect(tables()).not.toContain('memory_hubs');
    db.close();

    expect(MEMORY_SQLITE_SCHEMA_VERSION).toBeGreaterThanOrEqual(3);
    const store = new SqliteMemoryStore({ path });
    expect((await store.getRecord(company)).record).toMatchObject({
      title: 'Company',
      body: 'Who we are.',
      number: 1,
    });
    expect((await store.getRecord(company)).hub).toBeNull();
    expect(await store.listHubs()).toEqual([]);
    await store.addHub({ id: company, slug: 'company' });
    await store.addHub({ id: project });
    await store.close();

    const check = new DatabaseSync(path);
    expect(
      (check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    ).toBe(MEMORY_SQLITE_SCHEMA_VERSION);
    expect(
      check
        .prepare('SELECT record_id, slug, display_order FROM memory_hubs ORDER BY display_order')
        .all(),
    ).toEqual([
      expect.objectContaining({ record_id: company, slug: 'company', display_order: 0 }),
      expect.objectContaining({ record_id: project, slug: null, display_order: 1 }),
    ]);
    // A hub row needs its record.
    check.exec('PRAGMA foreign_keys = ON');
    expect(() =>
      check
        .prepare(
          `INSERT INTO memory_hubs (workspace_id, record_id, slug, added_at, added_by_name)
           SELECT workspace_id, 'missing', NULL, 'now', 'x' FROM memory_hubs LIMIT 1`,
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
    check.close();

    // Opening again changes nothing, and hubs survive a restart.
    const reopened = new SqliteMemoryStore({ path });
    expect((await reopened.listHubs()).map((entry) => entry.record.title)).toEqual([
      'Company',
      'Launch',
    ]);
    await reopened.close();
  });

  it('migrates a version 1 database straight to hubs', async () => {
    const path = join(tempDir(), 'old.db');
    const db = new DatabaseSync(path);
    const v1 = await import('./fixtures/memory-v1-schema.js');
    db.exec(v1.MEMORY_V1_SCHEMA);
    db.exec('PRAGMA user_version = 1');
    db.close();
    const store = new SqliteMemoryStore({ path });
    await store.addHub({ id: await note(store, 'Company') });
    expect(await store.listHubs()).toHaveLength(1);
    await store.close();
  });
});
