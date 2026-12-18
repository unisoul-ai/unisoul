import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CREATED_IN_PROJECT_REASON,
  InMemoryBackend,
  InMemoryMemoryStore,
  LOCAL_WORKSPACE_ID,
  MemoryError,
  SqliteBackend,
  memorySnapshotSha256,
  type MemoryChange,
  type MemoryLink,
  type MemorySearchOptions,
} from '../src/index.js';
import {
  BACKENDS,
  expectMemoryError,
  fixtureA as a,
  fixtureB as b,
  harness,
  testClock,
  type Fixture,
} from './helpers.js';

describe.each(BACKENDS)('memory store ($name)', (kind) => {
  function setup() {
    return harness(kind.make());
  }

  it('keeps overlapping calls correct: unique numbers, one winner per revision', async () => {
    const { commit, store, counts } = setup();
    const created = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        commit(a, { kind: 'create', type: 'task', title: `Parallel ${index}` }),
      ),
    );
    const numbers = created.map((result) => result.record.number).sort((x, y) => x! - y!);
    expect(numbers).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));

    const target = created[0]!.record;
    const outcomes = await Promise.allSettled(
      ['one', 'two', 'three'].map((word) =>
        commit(a, {
          kind: 'update',
          id: target.id,
          expectedRevision: 1,
          reason: `Rename ${word}`,
          patch: { title: `Renamed ${word}` },
        }),
      ),
    );
    expect(outcomes.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    for (const item of outcomes.filter((entry) => entry.status === 'rejected')) {
      expect((item as PromiseRejectedResult).reason).toMatchObject({ code: 'revision_conflict' });
    }
    expect((await store.getRecord(target.id, a)).record.revision).toBe(2);
    expect((await counts(a.workspaceId)).revisions).toBe(13);
  });

  it('finishes queued calls before close and refuses calls after it', async () => {
    const { commit, store } = setup();
    let settled = false;
    const pending = commit(a, { kind: 'create', type: 'note', title: 'Before close' });
    void pending.then(() => {
      settled = true;
    });
    await store.close();
    expect(settled).toBe(true);
    await expect(pending).resolves.toMatchObject({ revision: 1 });
    await expect(store.search({}, a)).rejects.toThrow('closed');
  });

  it('creates each type with defaults and a revision 1 row', async () => {
    const { commit, store } = setup();
    for (const [type, status] of [
      ['project', 'planned'],
      ['task', 'not_started'],
      ['note', 'active'],
      ['decision', 'proposed'],
    ] as const) {
      const result = await commit(a, {
        kind: 'create',
        type,
        title: `New ${type}`,
        tags: ['Alpha'],
      });
      expect(result.revision).toBe(1);
      expect(result.record).toMatchObject({
        type,
        status,
        revision: 1,
        tags: ['alpha'],
        createdByName: 'Claude a',
        createdByAgentConnectionId: a.actor.agentConnectionId,
        archivedAt: null,
      });
      if (type === 'task') {
        // A new task without a priority has none.
        expect(result.record.fields).toEqual({});
      }
      const history = await store.getHistory(result.record.id, {}, a);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        revision: 1,
        changeKind: 'create',
        actorName: 'Claude a',
        agentConnectionId: a.actor.agentConnectionId,
        client: 'Claude Code',
      });
      expect(history[0]!.snapshot).toMatchObject({
        type,
        title: `New ${type}`,
        status,
        archived_at: null,
      });
      expect(history[0]!.contentSha256).toBe(memorySnapshotSha256(history[0]!.snapshot));
    }
  });

  it('updates with optimistic concurrency and writes nothing on conflict', async () => {
    const { commit, make, counts } = setup();
    const task = await make(a, 'task', 'Write the spec');
    const updated = await commit(a, {
      kind: 'update',
      id: task.id,
      expectedRevision: 1,
      reason: 'Started work',
      patch: { status: 'in_progress', fields: { priority: 'high', assignee: 'Claude' } },
    });
    expect(updated.revision).toBe(2);
    expect(updated.record.fields).toEqual({ priority: 'high', assignee: 'Claude' });

    const before = await counts(a.workspaceId);
    const conflict = await expectMemoryError(
      commit(a, {
        kind: 'update',
        id: task.id,
        expectedRevision: 1,
        reason: 'Stale write',
        patch: { title: 'Stale' },
      }),
      'revision_conflict',
    );
    expect(conflict.details.currentRevision).toBe(2);
    expect((conflict.details.currentRecord as { title: string }).title).toBe('Write the spec');
    expect(await counts(a.workspaceId)).toEqual(before);

    await expectMemoryError(
      commit(a, {
        kind: 'update',
        id: task.id,
        expectedRevision: 2,
        reason: '',
        patch: { title: 'No reason' },
      }),
      'validation_failed',
    );
    expect(await counts(a.workspaceId)).toEqual(before);
  });

  it('lets exactly one of two concurrent updates win', async () => {
    const { commit, make, store } = setup();
    const note = await make(a, 'note', 'Race');
    const results = await Promise.allSettled(
      ['one', 'two'].map((label) =>
        commit(a, {
          kind: 'update',
          id: note.id,
          expectedRevision: 1,
          reason: `Writer ${label}`,
          patch: { body: label },
        }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(((rejected[0] as PromiseRejectedResult).reason as MemoryError).code).toBe(
      'revision_conflict',
    );
    const history = await store.getHistory(note.id, {}, a);
    expect(history.map((row) => row.revision)).toEqual([2, 1]);
  });

  it('archives and unarchives with status handling and keeps revisions', async () => {
    const { commit, make, store } = setup();
    const project = await make(a, 'project', 'Archive me', { body: 'zebracrossing' });
    const active = await commit(a, {
      kind: 'update',
      id: project.id,
      expectedRevision: 1,
      reason: 'Kick off',
      patch: { status: 'active' },
    });
    const archived = await commit(a, { kind: 'archive', id: project.id, reason: 'Shelved' });
    expect(archived.record.status).toBe('archived');
    expect(archived.record.archivedAt).toBeInstanceOf(Date);
    expect(archived.revision).toBe(active.revision + 1);

    const search = await store.search({ query: 'zebracrossing' }, a);
    expect(search.items).toHaveLength(0);
    const withArchived = await store.search({ query: 'zebracrossing', includeArchived: true }, a);
    expect(withArchived.items.map((hit) => hit.record.id)).toEqual([project.id]);

    await expectMemoryError(
      commit(a, {
        kind: 'update',
        id: project.id,
        expectedRevision: archived.revision,
        reason: 'Edit while archived',
        patch: { title: 'Nope' },
      }),
      'record_archived',
    );
    const note = await make(a, 'note', 'Link target');
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: project.id, toId: note.id, linkType: 'contains' }),
      'record_archived',
    );

    const restored = await commit(a, { kind: 'unarchive', id: project.id, reason: 'Back on' });
    expect(restored.record.status).toBe('active');
    expect(restored.record.archivedAt).toBeNull();
    const history = await store.getHistory(project.id, {}, a);
    expect(history.map((row) => row.changeKind)).toEqual([
      'unarchive',
      'archive',
      'update',
      'create',
    ]);

    // A note keeps its status; only archived_at moves.
    const archivedNote = await commit(a, { kind: 'archive', id: note.id, reason: 'Done with it' });
    expect(archivedNote.record.status).toBe('active');
    expect(archivedNote.record.archivedAt).not.toBeNull();

    // A task archived from its default status comes back to it.
    const task = await make(a, 'task', 'Archived task');
    await commit(a, { kind: 'archive', id: task.id, reason: 'Parked' });
    const back = await commit(a, { kind: 'unarchive', id: task.id, reason: 'Unparked' });
    expect(back.record.status).toBe('not_started');
    await expectMemoryError(
      commit(a, { kind: 'unarchive', id: task.id, reason: 'Again' }),
      'validation_failed',
    );
  });

  it('contains: one parent, replace_parent moves it, only project to task/note/decision', async () => {
    const { commit, make, store } = setup();
    const p1 = await make(a, 'project', 'Parent one');
    const p2 = await make(a, 'project', 'Parent two');
    const task = await make(a, 'task', 'Child task');
    const decision = await make(a, 'decision', 'Child decision');

    const first = await commit(a, {
      kind: 'link',
      fromId: p1.id,
      toId: task.id,
      linkType: 'contains',
    });
    expect(first.link).toMatchObject({
      fromId: p1.id,
      toId: task.id,
      linkType: 'contains',
      removedAt: null,
    });
    await commit(a, { kind: 'link', fromId: p1.id, toId: decision.id, linkType: 'contains' });

    await expectMemoryError(
      commit(a, { kind: 'link', fromId: p2.id, toId: task.id, linkType: 'contains' }),
      'parent_conflict',
    );
    const moved = await commit(a, {
      kind: 'link',
      fromId: p2.id,
      toId: task.id,
      linkType: 'contains',
      replaceParent: true,
      reason: 'Belongs in two',
    });
    expect(moved.replacedLink).toMatchObject({
      id: first.link!.id,
      removedReason: 'Belongs in two',
    });
    expect(moved.replacedLink!.removedAt).toBeInstanceOf(Date);

    const child = await store.getRecord(task.id, a);
    expect(child.linksIn).toEqual([
      expect.objectContaining({ label: 'part of', other: expect.objectContaining({ id: p2.id }) }),
    ]);
    const parents = await store.getParentProjects([task.id, decision.id, p1.id], a);
    expect(parents.get(task.id)).toEqual({ id: p2.id, title: 'Parent two', key: 'PT' });
    expect(parents.get(decision.id)).toEqual({ id: p1.id, title: 'Parent one', key: 'PO' });
    expect(parents.has(p1.id)).toBe(false);

    await expectMemoryError(
      commit(a, { kind: 'link', fromId: p1.id, toId: p2.id, linkType: 'contains' }),
      'link_rule_violation',
    );
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: task.id, toId: decision.id, linkType: 'contains' }),
      'link_rule_violation',
    );
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: task.id, toId: task.id, linkType: 'related_to' }),
      'link_rule_violation',
    );
  });

  it('depends_on: tasks only, rejects direct and indirect cycles', async () => {
    const { commit, make, store } = setup();
    const t1 = await make(a, 'task', 'Dep one');
    const t2 = await make(a, 'task', 'Dep two');
    const t3 = await make(a, 'task', 'Dep three');
    const note = await make(a, 'note', 'Not a task');
    await commit(a, { kind: 'link', fromId: t1.id, toId: t2.id, linkType: 'depends_on' });
    await commit(a, { kind: 'link', fromId: t2.id, toId: t3.id, linkType: 'depends_on' });
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: t2.id, toId: t1.id, linkType: 'depends_on' }),
      'cycle_detected',
    );
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: t3.id, toId: t1.id, linkType: 'depends_on' }),
      'cycle_detected',
    );
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: t1.id, toId: note.id, linkType: 'depends_on' }),
      'link_rule_violation',
    );

    const view = await store.getRecord(t2.id, a);
    expect(view.linksOut.map((link) => [link.label, link.other.id])).toEqual([
      ['depends on', t3.id],
    ]);
    expect(view.linksIn.map((link) => [link.label, link.other.id])).toEqual([['blocks', t1.id]]);
  });

  it('depends_on: concurrent opposite links cannot both succeed', async () => {
    const { commit, make } = setup();
    const x = await make(a, 'task', 'Race X');
    const y = await make(a, 'task', 'Race Y');
    const results = await Promise.allSettled([
      commit(a, { kind: 'link', fromId: x.id, toId: y.id, linkType: 'depends_on' }),
      commit(a, { kind: 'link', fromId: y.id, toId: x.id, linkType: 'depends_on' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (result) => result.status === 'rejected',
    ) as PromiseRejectedResult;
    expect((rejected.reason as MemoryError).code).toBe('cycle_detected');
  });

  it('related_to: stored once in either order, readable from both ends', async () => {
    const { commit, make, store } = setup();
    const left = await make(a, 'note', 'Left');
    const right = await make(a, 'decision', 'Right');
    const created = await commit(a, {
      kind: 'link',
      fromId: right.id,
      toId: left.id,
      linkType: 'related_to',
    });
    const [low, high] = [left.id, right.id].sort();
    expect([created.link!.fromId, created.link!.toId]).toEqual([low, high]);
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: left.id, toId: right.id, linkType: 'related_to' }),
      'link_rule_violation',
    );
    for (const [self, other] of [
      [left.id, right.id],
      [right.id, left.id],
    ]) {
      const view = await store.getRecord(self!, a);
      expect(view.linksOut).toEqual([
        expect.objectContaining({
          label: 'related',
          other: expect.objectContaining({ id: other }),
        }),
      ]);
      expect(view.linksIn).toEqual([
        expect.objectContaining({
          label: 'related',
          other: expect.objectContaining({ id: other }),
        }),
      ]);
    }
  });

  it('never hard-deletes: unlink soft-removes and every row survives', async () => {
    const { commit, make, counts, backend } = setup();
    const project = await make(a, 'project', 'Soft project');
    const task = await make(a, 'task', 'Soft task');
    const linked = await commit(a, {
      kind: 'link',
      fromId: project.id,
      toId: task.id,
      linkType: 'contains',
    });
    const before = await counts(a.workspaceId);

    await expectMemoryError(
      commit(a, {
        kind: 'unlink',
        fromId: project.id,
        toId: task.id,
        linkType: 'contains',
        reason: '',
      }),
      'validation_failed',
    );
    const unlinked = await commit(a, {
      kind: 'unlink',
      fromId: project.id,
      toId: task.id,
      linkType: 'contains',
      reason: 'Wrong project',
    });
    expect(unlinked.link).toMatchObject({
      id: linked.link!.id,
      removedReason: 'Wrong project',
      removedByName: 'Claude a',
    });
    await expectMemoryError(
      commit(a, {
        kind: 'unlink',
        fromId: project.id,
        toId: task.id,
        linkType: 'contains',
        reason: 'Again',
      }),
      'not_found',
    );
    await commit(a, { kind: 'archive', id: task.id, reason: 'Gone' });
    await commit(a, { kind: 'archive', id: project.id, reason: 'Gone' });

    const after = await counts(a.workspaceId);
    expect(after.records).toBe(before.records);
    expect(after.links).toBe(before.links);
    expect(after.revisions).toBe(before.revisions + 2);
    const stored = (await backend.listLinks(a.workspaceId, { activeOnly: false })).find(
      (link: MemoryLink) => link.id === linked.link!.id,
    );
    expect(stored?.removedAt).not.toBeNull();
    // The link can be re-added after an unlink, as a new row.
    await commit(a, { kind: 'unarchive', id: task.id, reason: 'Back' });
    await commit(a, { kind: 'unarchive', id: project.id, reason: 'Back' });
    await commit(a, { kind: 'link', fromId: project.id, toId: task.id, linkType: 'contains' });
    expect((await counts(a.workspaceId)).links).toBe(before.links + 1);
  });

  it('search: ranking, filters, project children and pagination', async () => {
    const { commit, make, store } = setup();
    const tag = 'search-tag';
    const project = await make(a, 'project', 'Search project', { tags: [tag] });
    const strong = await make(a, 'task', 'Quokka migration plan', {
      body: 'quokka quokka',
      tags: [tag],
      fields: { priority: 'urgent', order: 2 },
    });
    const weak = await make(a, 'note', 'Unrelated title', {
      body: 'This long note mentions a quokka only once, among many other words about the plan.',
      tags: [tag],
    });
    const third = await make(a, 'task', 'Third task', { tags: [tag], fields: { order: 1 } });
    const fourth = await make(a, 'task', 'Fourth task', { tags: [tag], status: 'waiting' });
    for (const child of [strong, third, fourth]) {
      await commit(a, { kind: 'link', fromId: project.id, toId: child.id, linkType: 'contains' });
    }

    const ranked = await store.search({ query: 'quokka' }, a);
    expect(ranked.items.map((hit) => hit.record.id)).toEqual([strong.id, weak.id]);
    expect(ranked.items[0]!.rank!).toBeGreaterThan(ranked.items[1]!.rank!);

    const firstRank = await store.search({ query: 'quokka', limit: 1 }, a);
    expect(firstRank.items.map((hit) => hit.record.id)).toEqual([strong.id]);
    const secondRank = await store.search(
      { query: 'quokka', limit: 1, cursor: firstRank.nextCursor },
      a,
    );
    expect(secondRank.items.map((hit) => hit.record.id)).toEqual([weak.id]);
    expect(secondRank.nextCursor).toBeNull();

    expect(
      (await store.search({ tag, type: 'task' }, a)).items.map((hit) => hit.record.id),
    ).toEqual([fourth.id, third.id, strong.id]);
    expect(
      (await store.search({ tag, status: 'waiting' }, a)).items.map((hit) => hit.record.id),
    ).toEqual([fourth.id]);
    expect(
      (await store.search({ tag, priority: 'urgent' }, a)).items.map((hit) => hit.record.id),
    ).toEqual([strong.id]);

    // Project children: fields.order first (nulls last), then updated_at.
    const children = await store.search({ projectId: project.id }, a);
    expect(children.items.map((hit) => hit.record.id)).toEqual([third.id, strong.id, fourth.id]);
    const pages: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof store.search>> = await store.search(
        { projectId: project.id, limit: 1, cursor },
        a,
      );
      pages.push(...page.items.map((hit) => hit.record.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages).toEqual([third.id, strong.id, fourth.id]);

    // Recent pagination across the tag, stable and complete.
    const recent: string[] = [];
    cursor = null;
    do {
      const page: Awaited<ReturnType<typeof store.search>> = await store.search(
        { tag, limit: 2, cursor },
        a,
      );
      recent.push(...page.items.map((hit) => hit.record.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(recent).toEqual([fourth.id, third.id, weak.id, strong.id, project.id]);

    await expectMemoryError(store.search({ cursor: 'not-a-cursor' }, a), 'validation_failed');
    await expectMemoryError(
      store.search({ query: 'quokka', cursor: children.nextCursor ?? 'eyJtIjoib3JkZXIifQ' }, a),
      'validation_failed',
    );
    await expectMemoryError(store.search({ query: 'x'.repeat(501) }, a), 'validation_failed');
    await expectMemoryError(store.search({ limit: 0 }, a), 'validation_failed');
  });

  it('search: query syntax (all words, phrases, or, exclusions)', async () => {
    const { make, store } = setup();
    const both = await make(a, 'note', 'Launch checklist', { body: 'press release draft' });
    const one = await make(a, 'note', 'Launch day', { body: 'venue booking' });
    const other = await make(a, 'note', 'Budget', { body: 'press kit costs' });
    const ids = async (query: string) =>
      (await store.search({ query }, a)).items.map((hit) => hit.record.id).sort();
    expect(await ids('launch press')).toEqual([both.id]);
    expect(await ids('"press release"')).toEqual([both.id]);
    expect(await ids('"release press"')).toEqual([]);
    expect(await ids('venue or kit')).toEqual([one.id, other.id].sort());
    expect(await ids('launch -venue')).toEqual([both.id]);
    expect(await ids('LAUNCH')).toEqual([both.id, one.id].sort());
    expect(await ids('!!!')).toEqual([]);
  });

  it('history: newest first, limit and beforeRevision', async () => {
    const { commit, make, store } = setup();
    const note = await make(a, 'note', 'History');
    for (let revision = 1; revision <= 4; revision += 1) {
      await commit(a, {
        kind: 'update',
        id: note.id,
        expectedRevision: revision,
        reason: `Edit ${revision}`,
        patch: { body: `v${revision + 1}` },
      });
    }
    const all = await store.getHistory(note.id, {}, a);
    expect(all.map((row) => row.revision)).toEqual([5, 4, 3, 2, 1]);
    expect(all[0]).toMatchObject({ reason: 'Edit 4', changeKind: 'update' });
    expect(all[0]!.snapshot.body).toBe('v5');
    expect((await store.getHistory(note.id, { limit: 2 }, a)).map((row) => row.revision)).toEqual([
      5, 4,
    ]);
    expect(
      (await store.getHistory(note.id, { beforeRevision: 3, limit: 5 }, a)).map(
        (row) => row.revision,
      ),
    ).toEqual([2, 1]);
  });

  it('isolates workspaces for reads, writes and links', async () => {
    const { commit, make, store } = setup();
    const secret = await make(a, 'task', 'Workspace A only', { body: 'wombatisolation' });
    const mine = await make(b, 'task', 'Workspace B task');

    await expectMemoryError(store.getRecord(secret.id, b), 'not_found');
    await expectMemoryError(store.getHistory(secret.id, {}, b), 'not_found');
    expect((await store.search({ query: 'wombatisolation' }, b)).items).toHaveLength(0);
    await expectMemoryError(
      commit(b, {
        kind: 'update',
        id: secret.id,
        expectedRevision: 1,
        reason: 'Cross-workspace',
        patch: { title: 'Hijacked' },
      }),
      'not_found',
    );
    await expectMemoryError(
      commit(b, { kind: 'archive', id: secret.id, reason: 'x' }),
      'not_found',
    );
    await expectMemoryError(
      commit(b, { kind: 'link', fromId: mine.id, toId: secret.id, linkType: 'depends_on' }),
      'not_found',
    );
    await expectMemoryError(
      commit(a, { kind: 'link', fromId: secret.id, toId: mine.id, linkType: 'related_to' }),
      'not_found',
    );
    const unchanged = await store.getRecord(secret.id, a);
    expect(unchanged.record).toMatchObject({ title: 'Workspace A only', revision: 1 });
    expect((await store.getSummary({}, b)).total).toBe(1);
  });

  it('search: assignee, area and updated_since filters are exact, combinable and isolated', async () => {
    const clock = testClock();
    const { commit, make, store } = harness(kind.make(), { now: clock.now });
    const ws: Fixture = a;
    const other: Fixture = b;
    const at = async <T>(iso: string, run: () => Promise<T>) => {
      clock.set(iso);
      return run();
    };
    const task = (title: string, fields: Record<string, unknown>, tags: string[] = []) =>
      make(ws, 'task', title, { fields, tags });
    const project = await at('2026-12-08T00:00:00Z', () => make(ws, 'project', 'Filter project'));
    const cody = await at('2026-12-05T00:00:00Z', () =>
      task('Cody one', { assignee: 'Cody', area: 'Backend', priority: 'high' }, ['memory']),
    );
    const codyCase = await at('2026-12-04T23:59:59.999Z', () =>
      task('Cody two', { assignee: '  cODY ', area: 'web' }),
    );
    const riley = await at('2026-12-06T12:00:00Z', () =>
      task('Riley', { assignee: 'Riley', area: 'backend', priority: 'high' }),
    );
    const nobody = await at('2026-12-01T00:00:00Z', () => task('Unassigned', { area: 'Backend' }));
    const note = await at('2026-12-07T00:00:00Z', () =>
      make(ws, 'note', 'Note mentioning Cody', { body: 'assignee Cody' }),
    );
    await make(other, 'task', 'Other Cody', { fields: { assignee: 'Cody', area: 'Backend' } });
    await commit(ws, { kind: 'link', fromId: project.id, toId: cody.id, linkType: 'contains' });
    await commit(ws, { kind: 'link', fromId: project.id, toId: riley.id, linkType: 'contains' });

    const ids = async (options: MemorySearchOptions) =>
      (await store.search(options, ws)).items.map((hit) => hit.record.id).sort();
    const sorted = (...list: string[]) => [...list].sort();

    expect(await ids({ assignee: 'cody' })).toEqual(sorted(cody.id, codyCase.id));
    expect(await ids({ assignee: ' CODY  ' })).toEqual(sorted(cody.id, codyCase.id));
    expect(await ids({ assignee: 'Cod' })).toEqual([]);
    expect(await ids({ area: 'BACKEND' })).toEqual(sorted(cody.id, riley.id, nobody.id));
    expect(await ids({ assignee: 'cody', area: 'backend' })).toEqual([cody.id]);
    expect(await ids({ assignee: 'Cody', type: 'note' })).toEqual([]);
    expect(await ids({ area: 'backend', priority: 'high' })).toEqual(sorted(cody.id, riley.id));
    expect(await ids({ assignee: 'cody', status: 'not_started' })).toEqual(
      sorted(cody.id, codyCase.id),
    );
    expect(await ids({ assignee: 'cody', status: 'done' })).toEqual([]);
    expect(await ids({ area: 'backend', tag: 'memory' })).toEqual([cody.id]);
    expect(await ids({ area: 'backend', projectId: project.id })).toEqual(
      sorted(cody.id, riley.id),
    );
    expect(await ids({ assignee: 'cody', query: 'two' })).toEqual([codyCase.id]);

    // updated_since is inclusive, with a date (00:00Z) or a datetime with an offset.
    expect(await ids({ updatedSince: '2026-12-05' })).toEqual(
      sorted(cody.id, riley.id, note.id, project.id),
    );
    expect(await ids({ updatedSince: '2026-12-05T10:00:00+10:00' })).toEqual(
      sorted(cody.id, riley.id, note.id, project.id),
    );
    expect(await ids({ updatedSince: '2026-12-05T00:00:00.001Z' })).toEqual(
      sorted(riley.id, note.id, project.id),
    );
    expect(await ids({ updatedSince: '2026-12-05', type: 'task', area: 'backend' })).toEqual(
      sorted(cody.id, riley.id),
    );
    expect(await ids({ updatedSince: '2026-12-05', assignee: 'cody' })).toEqual([cody.id]);

    // Archived records stay hidden unless asked for, even when a filter matches.
    await at('2026-12-09T00:00:00Z', () =>
      commit(ws, { kind: 'archive', id: nobody.id, reason: 'Parked' }),
    );
    expect(await ids({ area: 'backend' })).toEqual(sorted(cody.id, riley.id));
    expect(await ids({ area: 'backend', includeArchived: true })).toEqual(
      sorted(cody.id, riley.id, nobody.id),
    );

    // Pagination with a filter: two pages, no overlap, nothing from the other workspace.
    const first = await store.search({ area: 'backend', limit: 1 }, ws);
    expect(first.items.map((hit) => hit.record.id)).toEqual([riley.id]);
    expect(first.nextCursor).not.toBeNull();
    const second = await store.search({ area: 'backend', limit: 1, cursor: first.nextCursor }, ws);
    expect(second.items.map((hit) => hit.record.id)).toEqual([cody.id]);
    expect(second.nextCursor).toBeNull();

    for (const [options, field] of [
      [{ assignee: '  ' }, 'assignee'],
      [{ area: '' }, 'area'],
      [{ updatedSince: '2026-02-30' }, 'updated_since'],
      [{ updatedSince: 'yesterday' }, 'updated_since'],
    ] as const) {
      const error = await expectMemoryError(store.search(options, ws), 'validation_failed');
      expect(error.details).toEqual({ field });
    }
  });

  it('create with parentProjectId writes the record, revision 1 and one contains link together', async () => {
    const { commit, make, counts, store } = setup();
    const project = await make(a, 'project', 'Linked project');
    const before = await counts(a.workspaceId);
    for (const type of ['task', 'note', 'decision'] as const) {
      const result = await commit(a, {
        kind: 'create',
        type,
        title: `Linked ${type}`,
        parentProjectId: project.id.toUpperCase(),
      });
      expect(result.revision).toBe(1);
      expect(result.record).toMatchObject({ type, revision: 1, title: `Linked ${type}` });
      expect(result.record.id).not.toBe(project.id);
      expect(result.link).toMatchObject({
        fromId: project.id,
        toId: result.record.id,
        linkType: 'contains',
        reason: CREATED_IN_PROJECT_REASON,
        createdByName: a.actor.name,
        createdByAgentConnectionId: a.actor.agentConnectionId,
        removedAt: null,
      });
      const revisions = await store.getHistory(result.record.id, {}, a);
      expect(revisions).toHaveLength(1);
      expect(revisions[0]).toMatchObject({
        revision: 1,
        changeKind: 'create',
        actorName: a.actor.name,
        agentConnectionId: a.actor.agentConnectionId,
        client: 'Claude Code',
      });
      const child = await store.getRecord(result.record.id, a);
      expect(child.linksIn.map((link) => [link.label, link.other.id])).toEqual([
        ['part of', project.id],
      ]);
    }
    expect(await counts(a.workspaceId)).toEqual({
      records: before.records + 3,
      revisions: before.revisions + 3,
      links: before.links + 3,
    });
    const parent = await store.getRecord(project.id, a);
    expect(parent.record.revision).toBe(project.revision);
    expect(parent.linksOut.map((link) => link.label)).toEqual(['contains', 'contains', 'contains']);
    expect((await store.search({ projectId: project.id }, a)).items).toHaveLength(3);
    const summary = await store.getSummary({}, a);
    expect(summary).toMatchObject({
      total: 4,
      byType: { project: 1, task: 1, note: 1, decision: 1 },
      byStatus: { task: { not_started: 1 } },
      projects: [{ id: project.id, title: 'Linked project', taskCount: 1, archived: false }],
    });
  });

  it('create with an invalid parentProjectId writes nothing', async () => {
    const { commit, make, counts } = setup();
    const project = await make(a, 'project', 'Bad parent project');
    const archived = await make(a, 'project', 'Archived project');
    await commit(a, { kind: 'archive', id: archived.id, reason: 'Shelved' });
    const task = await make(a, 'task', 'Not a project');
    const foreign = await make(b, 'project', 'Other workspace project');
    const before = await counts(a.workspaceId);
    const otherBefore = await counts(b.workspaceId);
    const cases: Array<[Extract<MemoryChange, { kind: 'create' }>, string]> = [
      [{ kind: 'create', type: 'task', title: 'x', parentProjectId: randomUUID() }, 'not_found'],
      [{ kind: 'create', type: 'task', title: 'x', parentProjectId: foreign.id }, 'not_found'],
      [
        { kind: 'create', type: 'note', title: 'x', parentProjectId: task.id },
        'link_rule_violation',
      ],
      [
        { kind: 'create', type: 'task', title: 'x', parentProjectId: archived.id },
        'record_archived',
      ],
      [
        { kind: 'create', type: 'project', title: 'x', parentProjectId: project.id },
        'link_rule_violation',
      ],
      [{ kind: 'create', type: 'task', title: 'x', parentProjectId: 'nope' }, 'validation_failed'],
      [
        { kind: 'create', type: 'task', title: '', parentProjectId: project.id },
        'validation_failed',
      ],
    ];
    for (const [change, code] of cases) {
      const error = await expectMemoryError(commit(a, change), code);
      if (code === 'not_found') {
        // Another workspace's project reads exactly like a missing id.
        expect(error.message).toBe('No memory record with that id in this workspace.');
        expect(error.details).toEqual({ id: change.parentProjectId });
        expect(error.message).not.toContain(foreign.title);
      }
      if (change.parentProjectId === 'nope') {
        expect(error.details).toEqual({ field: 'parent_project_id' });
      }
      if (change.parentProjectId === task.id) {
        expect(error.message).toContain('Only a project can contain records');
      }
    }
    expect(await counts(a.workspaceId)).toEqual(before);
    expect(await counts(b.workspaceId)).toEqual(otherBefore);
  });

  it('create with parentProjectId rolls back the record when the link insert fails', async () => {
    const backend = kind.make();
    // Fail the link insert on whichever handle the transaction hands the engine.
    const transaction = backend.transaction.bind(backend);
    let fail = false;
    backend.transaction = (workspaceId, fn) =>
      transaction(workspaceId, async (tx) => {
        const original = tx.insertLink;
        tx.insertLink = (link) => {
          if (fail) throw new Error('simulated link insert failure');
          return original.call(tx, link);
        };
        try {
          return await fn(tx);
        } finally {
          tx.insertLink = original;
        }
      });
    const { commit, make, counts, store } = harness(backend);
    const project = await make(a, 'project', 'Rollback project');
    const before = await counts(a.workspaceId);
    fail = true;
    await expect(
      commit(a, { kind: 'create', type: 'task', title: 'Doomed', parentProjectId: project.id }),
    ).rejects.toThrow('simulated link insert failure');
    fail = false;
    expect(await counts(a.workspaceId)).toEqual(before);
    const titles = (await store.search({}, a)).items.map((hit) => hit.record.title);
    expect(titles).not.toContain('Doomed');
    expect((await store.search({ query: 'doomed' }, a)).items).toHaveLength(0);
  });

  it('blocks a write that contains an obvious secret', async () => {
    const { commit, counts } = setup();
    const before = await counts(a.workspaceId);
    // Obviously fake token shaped like what the scan flags. Never a real secret.
    const error = await expectMemoryError(
      commit(a, {
        kind: 'create',
        type: 'note',
        title: 'Deploy notes',
        body: `token ghp_${'F'.repeat(30)}`,
      }),
      'secret_detected',
    );
    expect(error.message).not.toContain('ghp_');
    expect(await counts(a.workspaceId)).toEqual(before);
  });

  it('records the person behind the Agent when the caller passes one', async () => {
    const { store } = setup();
    const userId = randomUUID();
    const created = await store.commitChange({
      workspaceId: a.workspaceId,
      actor: { ...a.actor, userId },
      change: { kind: 'create', type: 'note', title: 'With a person' },
    });
    expect(created.record).toMatchObject({ createdByUserId: userId, updatedByUserId: userId });
    const history = await store.getHistory(created.record.id, {}, a);
    expect(history[0]!.actorUserId).toBe(userId);
  });
});

describe('local defaults', () => {
  it('uses one implicit workspace and a default actor when callers pass none', async () => {
    const store = new InMemoryMemoryStore();
    const created = await store.commitChange({
      change: { kind: 'create', type: 'project', title: 'Local project' },
    });
    expect(created.record).toMatchObject({
      workspaceId: LOCAL_WORKSPACE_ID,
      createdByName: 'Agent',
      createdByAgentConnectionId: null,
      createdByUserId: null,
    });
    expect((await store.getRecord(created.record.id)).record.title).toBe('Local project');
    expect((await store.search()).items).toHaveLength(1);
    const named = new InMemoryMemoryStore({ defaultActor: { name: 'Cursor', client: 'cursor' } });
    const note = await named.commitChange({
      change: { kind: 'create', type: 'note', title: 'N' },
    });
    expect(note.record.createdByName).toBe('Cursor');
    expect((await named.getHistory(note.record.id))[0]!.client).toBe('cursor');
  });

  it('rejects calls after close', async () => {
    const store = new InMemoryMemoryStore();
    await store.close();
    await expect(store.search()).rejects.toThrow('closed');
  });

  it('rejects a bad workspace id or actor', async () => {
    const store = new InMemoryMemoryStore();
    await expectMemoryError(store.search({}, { workspaceId: 'nope' }), 'validation_failed');
    await expectMemoryError(
      store.commitChange({
        actor: { name: ' ' },
        change: { kind: 'create', type: 'note', title: 'x' },
      }),
      'validation_failed',
    );
    expect(() => new InMemoryMemoryStore({ defaultActor: { name: '' } })).toThrow(MemoryError);
  });

  it('keeps stored rows apart from the objects callers hold', async () => {
    const backend = new InMemoryBackend();
    const { make, store } = harness(backend);
    const note = await make(a, 'note', 'Original', { tags: ['one'] });
    note.tags.push('mutated');
    note.title = 'Changed';
    expect((await store.getRecord(note.id, a)).record).toMatchObject({
      title: 'Original',
      tags: ['one'],
    });
  });

  it('keeps nested transactions inside the outer one', async () => {
    for (const backend of [new InMemoryBackend(), new SqliteBackend(':memory:')]) {
      await expect(
        backend.transaction('ws', async (tx) => {
          await tx.transaction('ws', async () => undefined);
          throw new Error('outer');
        }),
      ).rejects.toThrow('outer');
    }
  });
});
