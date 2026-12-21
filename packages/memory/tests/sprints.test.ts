import { describe, expect, it } from 'vitest';
import {
  MemoryError,
  sprintPatchFromArgs,
  sprintSlugFromName,
  type MemoryRecord,
} from '../src/index.js';
import {
  BACKENDS,
  expectMemoryError,
  fixtureA as a,
  fixtureB as b,
  harness,
  type Fixture,
} from './helpers.js';

describe('sprint helpers', () => {
  it('derives slugs from names', () => {
    expect(sprintSlugFromName('  Phase 4: Ship it!  ')).toBe('phase-4-ship-it');
    expect(sprintSlugFromName('Café crème')).toBe('cafe-creme');
    expect(sprintSlugFromName('!!!')).toBe('sprint');
  });

  it('maps a snake_case patch and rejects unknown or empty ones', () => {
    expect(sprintPatchFromArgs({ name: 'N', starts_on: null, position: 2 })).toEqual({
      name: 'N',
      startsOn: null,
      position: 2,
    });
    expect(() => sprintPatchFromArgs({ status: 'active' })).toThrow(MemoryError);
    expect(() => sprintPatchFromArgs({})).toThrow(MemoryError);
    expect(() => sprintPatchFromArgs([])).toThrow(MemoryError);
  });
});

describe.each(BACKENDS)('memory sprints ($name)', (kind) => {
  function setup() {
    const h = harness(kind.make());
    const project = (fixture: Fixture, title = 'Stagehand') => h.make(fixture, 'project', title);
    const taskIn = (fixture: Fixture, projectId: string, title: string, sprintId?: string) =>
      h.make(fixture, 'task', title, {
        parentProjectId: projectId,
        ...(sprintId ? { sprintId } : {}),
      });
    const sprintOf = async (record: MemoryRecord) =>
      (await h.store.getRecord(record.id, a)).record.sprintId ?? null;
    return { ...h, project, taskIn, sprintOf };
  }

  it('creates, lists, gets and updates sprints with derived slugs and positions', async () => {
    const { store, project } = setup();
    const p = await project(a);
    const one = await store.createSprint(
      {
        projectId: p.id,
        name: '  Phase 4: Ship it!  ',
        goal: 'Ship the thing',
        startsOn: '2026-12-01',
        endsOn: '2026-12-14',
      },
      a,
    );
    expect(one).toMatchObject({
      name: 'Phase 4: Ship it!',
      slug: 'phase-4-ship-it',
      status: 'planned',
      position: 0,
      revision: 1,
      startsOn: '2026-12-01',
      endsOn: '2026-12-14',
      createdByName: 'Claude a',
      createdByAgentConnectionId: a.actor.agentConnectionId,
    });
    const two = await store.createSprint({ projectId: p.id, name: 'Phase 5', slug: 'p5' }, a);
    expect(two).toMatchObject({ slug: 'p5', position: 1 });
    const list = await store.listSprints(p.id, {}, a);
    expect(list.map((s) => s.slug)).toEqual(['phase-4-ship-it', 'p5']);
    expect(list[0]!.counts).toEqual({ total: 0, done: 0, unfinished: 0, byStatus: {} });

    const updated = await store.updateSprint(
      {
        sprintId: two.id,
        expectedRevision: 1,
        reason: 'Rename',
        patch: { name: 'Phase five', goal: null, endsOn: '2026-12-31' },
      },
      a,
    );
    expect(updated).toMatchObject({ name: 'Phase five', slug: 'p5', revision: 2, goal: null });
    await expectMemoryError(
      store.updateSprint(
        { sprintId: two.id, expectedRevision: 1, reason: 'Stale', patch: { position: 9 } },
        a,
      ),
      'revision_conflict',
    );
    await expectMemoryError(
      store.updateSprint(
        {
          sprintId: two.id,
          expectedRevision: 2,
          reason: 'Dates',
          patch: { startsOn: '2027-01-05' },
        },
        a,
      ),
      'validation_failed',
    );
    await expectMemoryError(
      store.updateSprint(
        {
          sprintId: two.id,
          expectedRevision: 2,
          reason: 'Slug',
          patch: { slug: 'phase-4-ship-it' },
        },
        a,
      ),
      'validation_failed',
    );
    const bySlug = await store.getSprint({ projectId: p.id, slug: 'p5' }, a);
    expect(bySlug.sprint.id).toBe(two.id);
    await expectMemoryError(store.getSprint({ projectId: p.id, slug: 'nope' }, a), 'not_found');
  });

  it('rejects duplicate slugs, bad dates and non-project or other-workspace parents', async () => {
    const { store, project, make } = setup();
    const p = await project(a);
    await store.createSprint({ projectId: p.id, name: 'Phase 1' }, a);
    const err = await expectMemoryError(
      store.createSprint({ projectId: p.id, name: 'phase 1' }, a),
      'validation_failed',
    );
    expect(err.message).toContain('phase-1');
    await expectMemoryError(
      store.createSprint(
        { projectId: p.id, name: 'Bad', startsOn: '2026-12-10', endsOn: '2026-12-01' },
        a,
      ),
      'validation_failed',
    );
    const note = await make(a, 'note', 'Not a project');
    await expectMemoryError(
      store.createSprint({ projectId: note.id, name: 'X' }, a),
      'sprint_rule_violation',
    );
    await expectMemoryError(store.createSprint({ projectId: p.id, name: 'X' }, b), 'not_found');
    await expectMemoryError(store.listSprints(note.id, {}, a), 'validation_failed');
    // Another project in the same workspace may reuse the slug.
    const other = await project(a, 'Other');
    await store.createSprint({ projectId: other.id, name: 'Phase 1' }, a);
  });

  it('allows one active sprint per project, including under a concurrent start', async () => {
    const { store, project } = setup();
    const p = await project(a);
    const one = await store.createSprint({ projectId: p.id, name: 'One' }, a);
    const two = await store.createSprint({ projectId: p.id, name: 'Two' }, a);
    const results = await Promise.allSettled([
      store.startSprint({ sprintId: one.id, reason: 'Go' }, a),
      store.startSprint({ sprintId: two.id, reason: 'Go' }, a),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.reason).toBeInstanceOf(MemoryError);
    expect((failed[0]!.reason as MemoryError).code).toBe('sprint_active_conflict');
    const activeName = (ok[0] as PromiseFulfilledResult<{ name: string }>).value.name;
    expect((failed[0]!.reason as MemoryError).message).toContain(`"${activeName}"`);
    await expectMemoryError(
      store.startSprint({ sprintId: activeName === 'One' ? one.id : two.id, reason: 'Again' }, a),
      'sprint_rule_violation',
    );
  });

  it('puts tasks in sprints only within their own project', async () => {
    const { store, project, taskIn, make, commit } = setup();
    const p = await project(a);
    const q = await project(a, 'Q');
    const sp = await store.createSprint({ projectId: p.id, name: 'S' }, a);
    const t = await taskIn(a, p.id, 'In sprint', sp.id);
    expect(t.sprintId).toBe(sp.id);
    const history = await store.getHistory(t.id, {}, a);
    expect(history[0]!.snapshot.sprint_id).toBe(sp.id);

    await expectMemoryError(taskIn(a, q.id, 'Wrong project', sp.id), 'sprint_rule_violation');
    await expectMemoryError(
      commit(a, { kind: 'create', type: 'task', title: 'No project', sprintId: sp.id }),
      'sprint_rule_violation',
    );
    await expectMemoryError(
      commit(a, {
        kind: 'create',
        type: 'note',
        title: 'Note',
        parentProjectId: p.id,
        sprintId: sp.id,
      }),
      'sprint_rule_violation',
    );
    const loose = await make(a, 'task', 'Loose task');
    await expectMemoryError(
      store.assignSprint({ taskIds: [loose.id], sprintId: sp.id, reason: 'Plan' }, a),
      'sprint_rule_violation',
    );
    const note = await make(a, 'note', 'A note', { parentProjectId: p.id });
    await expectMemoryError(
      store.assignSprint({ taskIds: [note.id], sprintId: sp.id, reason: 'Plan' }, a),
      'sprint_rule_violation',
    );
    await expectMemoryError(
      commit(a, {
        kind: 'update',
        id: note.id,
        expectedRevision: 1,
        reason: 'Plan',
        sprintId: sp.id,
      }),
      'sprint_rule_violation',
    );
    // Cross-workspace: b cannot see a's sprint or task.
    await expectMemoryError(
      store.assignSprint({ taskIds: [t.id], backlog: true, reason: 'x' }, b),
      'not_found',
    );
    const bp = await project(b);
    const bt = await taskIn(b, bp.id, 'B task');
    await expectMemoryError(
      store.assignSprint({ taskIds: [bt.id], sprintId: sp.id, reason: 'x' }, b),
      'not_found',
    );
    // Moving a sprint task to another project is refused until it is in the backlog.
    await expectMemoryError(
      commit(a, {
        kind: 'link',
        fromId: q.id,
        toId: t.id,
        linkType: 'contains',
        replaceParent: true,
      }),
      'sprint_rule_violation',
    );
    await expectMemoryError(
      commit(a, { kind: 'unlink', fromId: p.id, toId: t.id, linkType: 'contains', reason: 'x' }),
      'sprint_rule_violation',
    );
  });

  it('assigns up to 50 tasks and back to the backlog, one revision each', async () => {
    const { store, project, taskIn, commit, sprintOf } = setup();
    const p = await project(a);
    const sp = await store.createSprint({ projectId: p.id, name: 'S' }, a);
    const t1 = await taskIn(a, p.id, 'T1');
    const t2 = await taskIn(a, p.id, 'T2');
    const moved = await store.assignSprint(
      { taskIds: [t1.id, t2.id], sprintId: sp.id, reason: 'Planning phase 4' },
      a,
    );
    expect(moved.moved.map((r) => r.revision)).toEqual([2, 2]);
    expect(await sprintOf(t1)).toBe(sp.id);
    const history = await store.getHistory(t1.id, {}, a);
    expect(history[0]).toMatchObject({ revision: 2, reason: 'Planning phase 4' });
    expect(history[0]!.snapshot.sprint_id).toBe(sp.id);

    const again = await store.assignSprint(
      { taskIds: [t1.id], sprintId: sp.id, reason: 'Again' },
      a,
    );
    expect(again.unchangedIds).toEqual([t1.id]);

    const back = await store.assignSprint(
      { taskIds: [t2.id], backlog: true, reason: 'Not now' },
      a,
    );
    expect(back.moved[0]!.sprintId).toBeNull();
    const search = await store.search({ projectId: p.id, sprint: 'backlog' }, a);
    expect(search.items.map((hit) => hit.record.id)).toEqual([t2.id]);
    expect(search.items[0]!.sprint).toBeNull();
    const inSprint = await store.search({ projectId: p.id, sprint: 's' }, a);
    expect(inSprint.items.map((hit) => hit.record.id)).toEqual([t1.id]);
    expect(inSprint.items[0]!.sprint).toEqual({
      id: sp.id,
      name: 'S',
      slug: 's',
      status: 'planned',
      label: 'Next',
      projectId: p.id,
    });
    expect((await store.search({ sprintId: sp.id }, a)).items.map((hit) => hit.record.id)).toEqual([
      t1.id,
    ]);
    await expectMemoryError(store.search({ sprint: 's' }, a), 'validation_failed');
    await expectMemoryError(
      store.search({ sprint: 's', sprintId: sp.id, projectId: p.id }, a),
      'validation_failed',
    );

    await expectMemoryError(
      store.assignSprint(
        { taskIds: Array.from({ length: 51 }, () => t1.id), backlog: true, reason: 'x' },
        a,
      ),
      'validation_failed',
    );
    await expectMemoryError(
      store.assignSprint({ taskIds: [t1.id], sprintId: sp.id, backlog: true, reason: 'x' }, a),
      'validation_failed',
    );

    // Task update moves sprint with one revision.
    const current = (await store.getRecord(t2.id, a)).record;
    const updated = await commit(a, {
      kind: 'update',
      id: t2.id,
      expectedRevision: current.revision,
      reason: 'Pull into sprint',
      sprintId: sp.id,
    });
    expect(updated.record.sprintId).toBe(sp.id);
    const withPatch = await commit(a, {
      kind: 'update',
      id: t2.id,
      expectedRevision: updated.revision,
      reason: 'Start and drop',
      patch: { status: 'in_progress' },
      sprintId: null,
    });
    expect(withPatch.record).toMatchObject({ status: 'in_progress', sprintId: null });
  });

  it('completes a sprint: preview, dry run, backlog, next sprint, auto-created next, start_next', async () => {
    const { store, project, taskIn, commit, sprintOf } = setup();
    const p = await project(a);
    const s1 = await store.createSprint({ projectId: p.id, name: 'Phase 1' }, a);
    const s2 = await store.createSprint({ projectId: p.id, name: 'Phase 2' }, a);
    await store.startSprint({ sprintId: s1.id, reason: 'Kick off' }, a);
    const done = await taskIn(a, p.id, 'Done', s1.id);
    await commit(a, {
      kind: 'update',
      id: done.id,
      expectedRevision: 1,
      reason: 'x',
      patch: { status: 'done' },
    });
    const open1 = await taskIn(a, p.id, 'Open 1', s1.id);
    const open2 = await taskIn(a, p.id, 'Open 2', s1.id);
    await commit(a, {
      kind: 'update',
      id: open2.id,
      expectedRevision: 1,
      reason: 'x',
      patch: { status: 'in_progress' },
    });

    const preview = await store.completeSprint({ sprintId: s1.id }, a);
    expect(preview.completed).toBe(false);
    if (preview.completed) throw new Error('unreachable');
    expect(preview.preview.unfinishedTasks.map((t) => t.id).sort()).toEqual(
      [open1.id, open2.id].sort(),
    );
    expect(preview.preview.defaultNextSprintId).toBe(s2.id);
    expect(preview.preview.sprint.counts).toMatchObject({ total: 3, done: 1, unfinished: 2 });
    const readOnlyPreview = await store.previewSprintCompletion(s1.id, a);
    expect(readOnlyPreview.defaultNextSprintId).toBe(s2.id);
    const dry = await store.completeSprint(
      { sprintId: s1.id, unfinishedTo: 'next_sprint', dryRun: true },
      a,
    );
    expect(dry.completed).toBe(false);
    expect((await store.getSprint({ sprintId: s1.id }, a)).sprint.status).toBe('active');

    const result = await store.completeSprint(
      { sprintId: s1.id, unfinishedTo: 'next_sprint', startNext: true },
      a,
    );
    if (!result.completed) throw new Error('expected completion');
    expect(result.sprint).toMatchObject({ status: 'completed', revision: 3 });
    expect(result.nextSprint).toMatchObject({ id: s2.id, status: 'active' });
    expect(result.stats).toMatchObject({
      total: 3,
      done: 1,
      unfinished: 2,
      moved_to: { sprint_id: s2.id, count: 2 },
      by_status: { done: 1, not_started: 1, in_progress: 1 },
    });
    expect(result.stats.started_at).not.toBeNull();
    expect(result.sprint.completionStats).toEqual(result.stats);
    expect((await store.getSprint({ sprintId: s1.id }, a)).sprint.completionStats).toEqual(
      result.stats,
    );
    expect(await sprintOf(done)).toBe(s1.id);
    expect(await sprintOf(open1)).toBe(s2.id);
    const openHistory = await store.getHistory(open2.id, {}, a);
    expect(openHistory[0]).toMatchObject({ reason: 'Sprint Phase 1 completed' });
    expect((await store.getRecord(open2.id, a)).record.status).toBe('in_progress');

    // Completed sprints are read-only.
    await expectMemoryError(
      store.assignSprint({ taskIds: [open1.id], sprintId: s1.id, reason: 'x' }, a),
      'sprint_completed',
    );
    await expectMemoryError(
      store.assignSprint({ taskIds: [done.id], backlog: true, reason: 'x' }, a),
      'sprint_completed',
    );
    await expectMemoryError(
      store.updateSprint(
        { sprintId: s1.id, expectedRevision: 3, reason: 'x', patch: { name: 'Renamed' } },
        a,
      ),
      'sprint_completed',
    );
    await expectMemoryError(
      store.archiveSprint({ sprintId: s1.id, reason: 'x' }, a),
      'sprint_completed',
    );

    // No planned sprint after Phase 2: next_sprint needs a name, then creates it.
    await expectMemoryError(
      store.completeSprint({ sprintId: s2.id, unfinishedTo: 'next_sprint' }, a),
      'validation_failed',
    );
    const auto = await store.completeSprint(
      { sprintId: s2.id, unfinishedTo: 'next_sprint', nextSprintName: 'Phase 3' },
      a,
    );
    if (!auto.completed) throw new Error('expected completion');
    expect(auto.nextSprint).toMatchObject({
      name: 'Phase 3',
      slug: 'phase-3',
      status: 'planned',
      position: 2,
    });
    expect(await sprintOf(open1)).toBe(auto.nextSprint!.id);

    // Backlog: unfinished tasks leave the sprint.
    const s3 = auto.nextSprint!;
    await store.startSprint({ sprintId: s3.id, reason: 'Go' }, a);
    const toBacklog = await store.completeSprint({ sprintId: s3.id, unfinishedTo: 'backlog' }, a);
    if (!toBacklog.completed) throw new Error('expected completion');
    expect(toBacklog.stats.moved_to).toEqual({ sprint_id: null, count: 2 });
    expect(await sprintOf(open1)).toBeNull();

    // A sprint with no unfinished tasks completes without unfinished_to.
    const s4 = await store.createSprint({ projectId: p.id, name: 'Phase 4' }, a);
    await store.startSprint({ sprintId: s4.id, reason: 'Go' }, a);
    const empty = await store.completeSprint({ sprintId: s4.id }, a);
    expect(empty.completed).toBe(true);
    // Planned sprints cannot be completed.
    const s5 = await store.createSprint({ projectId: p.id, name: 'Phase 5' }, a);
    await expectMemoryError(
      store.completeSprint({ sprintId: s5.id, unfinishedTo: 'backlog' }, a),
      'sprint_rule_violation',
    );
    await expectMemoryError(
      store.completeSprint({ sprintId: s5.id, nextSprintId: s4.id, nextSprintName: 'x' }, a),
      'validation_failed',
    );
  });

  it('completes into a named next sprint and refuses one from another project', async () => {
    const { store, project, taskIn, sprintOf } = setup();
    const p = await project(a);
    const other = await project(a, 'Other');
    const s1 = await store.createSprint({ projectId: p.id, name: 'One' }, a);
    const s2 = await store.createSprint({ projectId: p.id, name: 'Two' }, a);
    const s3 = await store.createSprint({ projectId: p.id, name: 'Three' }, a);
    const elsewhere = await store.createSprint({ projectId: other.id, name: 'Elsewhere' }, a);
    await store.startSprint({ sprintId: s1.id, reason: 'Go' }, a);
    const open = await taskIn(a, p.id, 'Open', s1.id);
    await expectMemoryError(
      store.completeSprint(
        { sprintId: s1.id, unfinishedTo: 'next_sprint', nextSprintId: elsewhere.id },
        a,
      ),
      'sprint_rule_violation',
    );
    const result = await store.completeSprint(
      { sprintId: s1.id, unfinishedTo: 'next_sprint', nextSprintId: s3.id },
      a,
    );
    if (!result.completed) throw new Error('expected completion');
    expect(result.nextSprint!.id).toBe(s3.id);
    expect(await sprintOf(open)).toBe(s3.id);
    expect((await store.listSprints(p.id, {}, a)).find((s) => s.id === s2.id)!.counts.total).toBe(
      0,
    );
  });

  it('archives only planned sprints and returns their tasks to the backlog', async () => {
    const { store, project, taskIn, sprintOf } = setup();
    const p = await project(a);
    const sp = await store.createSprint({ projectId: p.id, name: 'Later' }, a);
    const t = await taskIn(a, p.id, 'Later task', sp.id);
    const result = await store.archiveSprint({ sprintId: sp.id, reason: 'Dropped' }, a);
    expect(result.movedTaskIds).toEqual([t.id]);
    expect(result.sprint.archivedAt).not.toBeNull();
    expect(await sprintOf(t)).toBeNull();
    const history = await store.getHistory(t.id, {}, a);
    expect(history[0]!.reason).toBe('Sprint Later archived: Dropped');
    expect(await store.listSprints(p.id, {}, a)).toHaveLength(0);
    expect(await store.listSprints(p.id, { includeArchived: true }, a)).toHaveLength(1);
    // The slug is free again.
    await store.createSprint({ projectId: p.id, name: 'Later' }, a);
    const active = await store.createSprint({ projectId: p.id, name: 'Now' }, a);
    await store.startSprint({ sprintId: active.id, reason: 'Go' }, a);
    await expectMemoryError(
      store.archiveSprint({ sprintId: active.id, reason: 'x' }, a),
      'sprint_rule_violation',
    );
    await expectMemoryError(
      store.archiveSprint({ sprintId: sp.id, reason: 'x' }, a),
      'sprint_rule_violation',
    );
  });

  it('existing actions without sprint arguments behave as before', async () => {
    const { project, taskIn, commit } = setup();
    const p = await project(a);
    const t = await taskIn(a, p.id, 'Plain');
    expect(t.sprintId).toBeNull();
    const updated = await commit(a, {
      kind: 'update',
      id: t.id,
      expectedRevision: 1,
      reason: 'Progress',
      patch: { status: 'in_progress' },
    });
    expect(updated.record.sprintId).toBeNull();
    await expectMemoryError(
      commit(a, { kind: 'update', id: t.id, expectedRevision: 2, reason: 'x', patch: {} }),
      'validation_failed',
    );
  });

  it('active search finds tasks in an active sprint across projects', async () => {
    const { store, project, taskIn } = setup();
    const p = await project(a);
    const q = await project(a, 'Q');
    const ps = await store.createSprint({ projectId: p.id, name: 'P sprint' }, a);
    const qs = await store.createSprint({ projectId: q.id, name: 'Q sprint' }, a);
    const pt = await taskIn(a, p.id, 'P task', ps.id);
    await taskIn(a, q.id, 'Q task', qs.id);
    await store.startSprint({ sprintId: ps.id, reason: 'Go' }, a);
    expect((await store.search({ sprint: 'active' }, a)).items.map((hit) => hit.record.id)).toEqual(
      [pt.id],
    );
    expect((await store.search({ sprint: 'active', projectId: q.id }, a)).items).toHaveLength(0);
    const detail = await store.getSprint({ sprintId: ps.id }, a);
    expect(detail.tasks.map((task) => task.id)).toEqual([pt.id]);
    expect(detail.tasksTruncated).toBe(false);
  });
});
