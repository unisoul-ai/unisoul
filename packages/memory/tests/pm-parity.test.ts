/**
 * Contract tests for the project-management parity changes (G1 to G8), run
 * against every local backend so the SQLite and in-memory stores agree.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LocalMemoryStore,
  MEMORY_SQLITE_SCHEMA_VERSION,
  SqliteMemoryStore,
  deriveProjectKey,
  dedupeProjectKey,
  memoryRecordUrl,
  memorySprintLabel,
  memorySprintUrl,
  normalizeProjectKey,
  parseMemoryRecordRef,
  type MemoryBatchOperation,
} from '../src/index.js';
import {
  BACKENDS,
  WS_A,
  expectMemoryError,
  fixtureA,
  fixtureB,
  harness,
  tempDir,
} from './helpers.js';

const a = fixtureA;
const AGENT_LOCAL = 'claude-code-laptop';

describe('memory refs and keys (pure)', () => {
  it('derives keys from title initials, deduped with a numeric suffix', () => {
    expect(deriveProjectKey('Development')).toBe('DEV');
    expect(deriveProjectKey('Website relaunch')).toBe('WR');
    expect(deriveProjectKey('Unisoul memory PM parity')).toBe('UMPP');
    // Same rule as the hosted service (projectKeyBase / memory_project_key_base).
    expect(deriveProjectKey('A')).toBe('PRJ');
    expect(deriveProjectKey('2027 plan')).toBe('PRJ');
    expect(deriveProjectKey('Phase 2 launch')).toBe('P2L');
    expect(deriveProjectKey('—')).toBe('PRJ');
    expect(deriveProjectKey('Q1 roadmap')).toBe('QR');
    expect(deriveProjectKey('One two three four five six seven')).toBe('OTTFFS');
    const taken = new Set(['DEV', 'DEV2']);
    expect(dedupeProjectKey('DEV', (key) => taken.has(key))).toBe('DEV3');
    expect(dedupeProjectKey('ABCDEF', (key) => key === 'ABCDEF')).toBe('ABCDE2');
  });

  it('validates keys', () => {
    expect(normalizeProjectKey('dev')).toBe('DEV');
    for (const bad of ['D', '1DEV', 'TOOLONGX', 'DE-V', '']) {
      expect(() => normalizeProjectKey(bad)).toThrow(/key/);
    }
  });

  it('parses uuids, KEY-n, #n and n', () => {
    expect(parseMemoryRecordRef('DEV-12', 'id')).toEqual({ number: 12, key: 'DEV' });
    expect(parseMemoryRecordRef('#7', 'id')).toEqual({ number: 7, key: null });
    expect(parseMemoryRecordRef('7', 'id')).toEqual({ number: 7, key: null });
    expect(parseMemoryRecordRef(7, 'id')).toEqual({ number: 7, key: null });
    expect(parseMemoryRecordRef(WS_A.toUpperCase(), 'id')).toEqual({ id: WS_A });
    expect(() => parseMemoryRecordRef('DEV-0', 'id')).toThrow();
    expect(() => parseMemoryRecordRef('nope', 'id')).toThrow(/ref like DEV-12/);
  });

  it('builds record and sprint urls', () => {
    const base = 'https://unisoul.example';
    expect(memoryRecordUrl(base, 'abc')).toBe('https://unisoul.example/my-anything/memory/abc');
    expect(memorySprintUrl(base, { id: 's1', projectId: 'p1', slug: 'week-1' })).toBe(
      'https://unisoul.example/my-anything/memory/p1?sprint=week-1',
    );
    expect(memorySprintUrl(base, { id: 's1', projectId: null, slug: 'mvp' })).toBe(
      'https://unisoul.example/my-anything/memory/sprints/s1',
    );
  });

  it('labels sprints', () => {
    expect(memorySprintLabel('active', false)).toBe('Current');
    expect(memorySprintLabel('planned', true)).toBe('Next');
    expect(memorySprintLabel('planned', false)).toBe('Future');
    expect(memorySprintLabel('completed', false)).toBe('Done');
  });
});

describe.each(BACKENDS)('memory PM parity ($name)', ({ make }) => {
  it('G2: numbers every record, keys projects and builds refs', async () => {
    const { store, make: mk } = harness(make());
    const project = await mk(a, 'project', 'Development');
    const other = await mk(a, 'project', 'Devops', { key: 'ops' });
    const task = await mk(a, 'task', 'Ship it', { parentProjectId: project.id });
    const loose = await mk(a, 'note', 'Loose');
    expect([project.number, other.number, task.number, loose.number]).toEqual([1, 2, 3, 4]);
    expect(project).toMatchObject({ key: 'DEV', ref: '#1' });
    expect(other.key).toBe('OPS');
    expect(task.ref).toBe('DEV-3');
    expect(loose.ref).toBe('#4');

    // Any id arg takes a ref.
    for (const ref of ['DEV-3', '#3', '3', 'dev-3']) {
      expect((await store.getRecord(ref, a)).record.id).toBe(task.id);
    }
    // Moving the task changes the prefix; the old ref still resolves by number.
    await store.commitChange({
      ...a,
      change: {
        kind: 'link',
        fromId: 'OPS-2',
        toId: 'DEV-3',
        linkType: 'contains',
        replaceParent: true,
      },
    });
    const moved = (await store.getRecord('DEV-3', a)).record;
    expect(moved.ref).toBe('OPS-3');
    await expectMemoryError(store.getRecord('#99', a), 'not_found');
    // A project resolves by its key in capitals; a lower-case word is not a key.
    expect((await store.getRecord('DEV', a)).record.id).toBe(project.id);
    await expectMemoryError(store.getRecord('NOPE', a), 'not_found');
    await expectMemoryError(store.getRecord('dev', a), 'validation_failed');

    // Search: an exact ref comes first.
    await mk(a, 'task', 'Mentions OPS-3 in the title', { parentProjectId: other.id });
    const hits = await store.search({ query: 'OPS-3' }, a);
    expect(hits.items[0]!.record.id).toBe(task.id);

    // Keys: validated, unique, changeable.
    await expectMemoryError(
      store.commitChange({
        ...a,
        change: { kind: 'create', type: 'project', title: 'Clash', key: 'DEV' },
      }),
      'validation_failed',
    );
    await expectMemoryError(
      store.commitChange({
        ...a,
        change: { kind: 'create', type: 'task', title: 'No key', key: 'ABC' },
      }),
      'validation_failed',
    );
    const renamed = await store.commitChange({
      ...a,
      change: {
        kind: 'update',
        id: '#1',
        expectedRevision: 1,
        reason: 'Shorter key',
        patch: { key: 'dv' },
      },
    });
    expect(renamed.record.key).toBe('DV');
    const dupe = await mk(a, 'project', 'Development');
    expect(dupe.key).toBe('DEV');
    const third = await mk(a, 'project', 'Dev');
    expect(third.key).toBe('DEV2');
  });

  it('G2: concurrent creates never share a number', async () => {
    const { store } = harness(make());
    const created = await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        store.commitChange({
          ...a,
          change: { kind: 'create', type: 'note', title: `Note ${index}` },
        }),
      ),
    );
    const numbers = created.map((result) => result.record.number);
    expect(new Set(numbers).size).toBe(40);
    // Workspaces number independently.
    const other = await store.commitChange({
      ...fixtureB,
      change: { kind: 'create', type: 'note', title: 'First in B' },
    });
    expect(other.record.number).toBe(1);
  });

  it('G1: url only with webBaseUrl, on records, links, search hits and sprints', async () => {
    const plain = harness(make());
    const p0 = await plain.make(a, 'project', 'Plain');
    expect(p0.url).toBeUndefined();

    const backend = make();
    const store = new LocalMemoryStore(backend, { webBaseUrl: 'https://unisoul.example/' });
    const project = (
      await store.commitChange({ ...a, change: { kind: 'create', type: 'project', title: 'Web' } })
    ).record;
    const task = (
      await store.commitChange({
        ...a,
        change: { kind: 'create', type: 'task', title: 'Link me', parentProjectId: project.id },
      })
    ).record;
    expect(task.url).toBe(`https://unisoul.example/my-anything/memory/${task.id}`);
    const got = await store.getRecord(project.id, a);
    expect(got.linksOut[0]!.other).toMatchObject({ ref: 'WEB-2', url: task.url });
    expect((await store.search({ query: 'link' }, a)).items[0]!.record.url).toBe(task.url);
    const sprint = await store.createSprint({ projectId: project.id, name: 'Week 1' }, a);
    expect(sprint.url).toBe(
      `https://unisoul.example/my-anything/memory/${project.id}?sprint=week-1`,
    );
    const ws = await store.createSprint({ name: 'MVP' }, a);
    expect(ws.url).toBe(`https://unisoul.example/my-anything/memory/sprints/${ws.id}`);
  });

  it('G3: workspace sprints take tasks from any project; project sprints do not', async () => {
    const { store, make: mk } = harness(make());
    const p1 = await mk(a, 'project', 'Alpha');
    const p2 = await mk(a, 'project', 'Beta');
    const t1 = await mk(a, 'task', 'Alpha task', { parentProjectId: p1.id });
    const t2 = await mk(a, 'task', 'Beta task', {
      parentProjectId: p2.id,
      fields: { priority: 'high' },
    });
    const loose = await mk(a, 'task', 'No project');

    const ws = await store.createSprint({ name: 'MVP' }, a);
    expect(ws).toMatchObject({ projectId: null, label: 'Next' });
    const p1Sprint = await store.createSprint({ projectId: p1.id, name: 'Alpha week' }, a);

    // A task cannot join another project's project sprint.
    await expectMemoryError(
      store.assignSprint({ taskIds: [t2.id], sprintId: p1Sprint.id }, a),
      'sprint_rule_violation',
    );
    // Workspace sprint: any project, and a task with no project.
    const assigned = await store.assignSprint(
      { taskIds: ['ALP-3', t2.id, loose.id], sprintId: ws.id },
      a,
    );
    expect(assigned.moved).toHaveLength(3);
    // reason was optional; the stored reason is the action name.
    expect((await store.getHistory(t1.id, {}, a))[0]!.reason).toBe('sprint_assign');
    // Create straight into a workspace sprint without a project.
    const direct = await store.commitChange({
      ...a,
      change: { kind: 'create', type: 'task', title: 'Direct', sprintId: ws.id },
    });
    expect(direct.record.sprintId).toBe(ws.id);

    // A project sprint and a workspace sprint can be active together.
    await store.startSprint({ sprintId: ws.id }, a);
    await store.startSprint({ sprintId: p1Sprint.id, reason: 'Go' }, a);
    // One active workspace sprint per workspace.
    const ws2 = await store.createSprint({ name: 'Later' }, a);
    await expectMemoryError(store.startSprint({ sprintId: ws2.id }, a), 'sprint_active_conflict');
    // Slugs are unique among workspace sprints, separately from project sprints.
    await expectMemoryError(store.createSprint({ name: 'MVP' }, a), 'validation_failed');
    await store.createSprint({ projectId: p1.id, name: 'MVP' }, a);

    // A task in a workspace sprint can still move between projects.
    await store.commitChange({
      ...a,
      change: {
        kind: 'link',
        fromId: p2.id,
        toId: t1.id,
        linkType: 'contains',
        replaceParent: true,
      },
    });

    // Listing: workspace sprints by default, all with scope, labels and filters.
    const listed = await store.listSprints(undefined, {}, a);
    expect(listed.map((s) => [s.name, s.label])).toEqual([
      ['MVP', 'Current'],
      ['Later', 'Next'],
    ]);
    const all = await store.listSprints(null, { scope: 'all' }, a);
    expect(all).toHaveLength(4);
    expect((await store.listSprints(null, { status: 'current' }, a)).map((s) => s.id)).toEqual([
      ws.id,
    ]);
    expect((await store.listSprints(null, { status: 'next' }, a)).map((s) => s.id)).toEqual([
      ws2.id,
    ]);
    await store.createSprint({ name: 'Much later' }, a);
    expect((await store.listSprints(null, { status: 'future' }, a)).map((s) => s.name)).toEqual([
      'Much later',
    ]);
    // Sprint by slug without a project: a workspace sprint.
    expect((await store.getSprint({ slug: 'mvp' }, a)).sprint.id).toBe(ws.id);
    // Search sprint aliases.
    expect((await store.search({ sprint: 'current', type: 'task' }, a)).items).toHaveLength(4);
    expect((await store.search({ sprint: 'mvp' }, a)).items).toHaveLength(4);

    // Board: grouped by status with project chips, filterable by project.
    await store.commitChange({
      ...a,
      change: {
        kind: 'update',
        id: t2.id,
        expectedRevision: 2,
        reason: 'Started',
        patch: { status: 'in_progress' },
      },
    });
    const board = await store.getBoard({ sprint: 'current' }, a);
    expect(board.sprint.id).toBe(ws.id);
    const column = (status: string) => board.columns.find((c) => c.status === status)!.tasks;
    expect(column('in_progress').map((t) => t.task.id)).toEqual([t2.id]);
    expect(column('in_progress')[0]!.project).toMatchObject({
      id: p2.id,
      key: 'BET',
      title: 'Beta',
    });
    expect(
      column('not_started')
        .map((t) => t.project?.key ?? null)
        .sort(),
    ).toEqual(['BET', null, null]);
    const filtered = await store.getBoard({ sprintId: ws.id, projectId: p2.id }, a);
    expect(filtered.columns.flatMap((c) => c.tasks)).toHaveLength(2);
    // project_id + current: the project's own active sprint comes first.
    expect((await store.getBoard({ sprint: 'active', projectId: p1.id }, a)).sprint.id).toBe(
      p1Sprint.id,
    );
    expect((await store.getBoard({ sprint: 'next' }, a)).sprint.id).toBe(ws2.id);
  });

  it('G3: sprint_merge folds planned and completed sources (ADR 0132) and refuses active ones', async () => {
    const { store, make: mk } = harness(make());
    const p1 = await mk(a, 'project', 'Alpha');
    const p2 = await mk(a, 'project', 'Beta');
    const t1 = await mk(a, 'task', 'One', { parentProjectId: p1.id });
    const t2 = await mk(a, 'task', 'Two', { parentProjectId: p2.id });
    const t3 = await mk(a, 'task', 'Three', { parentProjectId: p1.id, status: 'done' });
    const s1 = await store.createSprint({ projectId: p1.id, name: 'MVP' }, a);
    const s2 = await store.createSprint({ projectId: p2.id, name: 'MVP' }, a);
    const s3 = await store.createSprint({ projectId: p1.id, name: 'MVP old' }, a);
    await store.assignSprint({ taskIds: [t1.id], sprintId: s1.id }, a);
    await store.assignSprint({ taskIds: [t2.id], sprintId: s2.id }, a);
    await store.assignSprint({ taskIds: [t3.id], sprintId: s3.id }, a);
    await store.startSprint({ sprintId: s3.id }, a);
    await store.completeSprint({ sprintId: s3.id, reason: 'Shipped' }, a);
    await store.startSprint({ sprintId: s2.id }, a);
    const target = await store.createSprint({ name: 'MVP' }, a);

    // A project sprint cannot take another project's tasks.
    await expectMemoryError(
      store.mergeSprints({ sourceSprintIds: [s2.id], targetSprintId: s1.id }, a),
      'sprint_rule_violation',
    );
    await expectMemoryError(
      store.mergeSprints({ sourceSprintIds: [target.id], targetSprintId: target.id }, a),
      'sprint_rule_violation',
    );

    // An active source is refused, and nothing moves.
    await expectMemoryError(
      store.mergeSprints({ sourceSprintIds: [s1.id, s2.id, s3.id], targetSprintId: target.id }, a),
      'sprint_rule_violation',
    );
    expect((await store.getRecord(t1.id, a)).record.sprintId).toBe(s1.id);
    await store.completeSprint({ sprintId: s2.id, unfinishedTo: 'backlog', reason: 'Fold' }, a);
    await store.assignSprint({ taskIds: [t2.id], sprintId: target.id }, a);

    const merged = await store.mergeSprints(
      { sourceSprintIds: [s1.id, s2.id, s3.id], targetSprintId: target.id },
      a,
    );
    // Every source task moves, completed sources included.
    expect(merged.movedTaskIds).toEqual([t1.id, t3.id]);
    const byId = new Map(merged.sources.map((s) => [s.id, s]));
    expect(byId.get(s1.id)).toMatchObject({ mergedIntoSprintId: target.id });
    expect(byId.get(s1.id)!.archivedAt).not.toBeNull();
    expect(byId.get(s2.id)).toMatchObject({ mergedIntoSprintId: target.id, archivedAt: null });
    // Completed: marked merged, stays completed and not archived.
    expect(byId.get(s3.id)).toMatchObject({
      mergedIntoSprintId: target.id,
      archivedAt: null,
      status: 'completed',
    });
    expect((await store.getRecord(t3.id, a)).record.sprintId).toBe(target.id);
    expect((await store.getSprint({ sprintId: target.id }, a)).tasks).toHaveLength(3);
    // Task revisions record the action name when no reason is given.
    expect((await store.getHistory(t1.id, {}, a))[0]!.reason).toBe('sprint_merge');
    // An archived (merged planned) source is refused; a merged completed one may merge again.
    await expectMemoryError(
      store.mergeSprints({ sourceSprintIds: [s1.id], targetSprintId: target.id }, a),
      'sprint_rule_violation',
    );
    const other = await store.createSprint({ name: 'Later' }, a);
    const again = await store.mergeSprints(
      { sourceSprintIds: [s3.id], targetSprintId: other.id, reason: 'Regroup' },
      a,
    );
    expect(again.movedTaskIds).toEqual([]);
    expect(again.sources[0]).toMatchObject({ mergedIntoSprintId: other.id });
    const withReason = await store.mergeSprints(
      { sourceSprintIds: [target.id], targetSprintId: other.id, reason: 'Regroup' },
      a,
    );
    expect(withReason.movedTaskIds).toHaveLength(3);
    expect((await store.getHistory(t1.id, {}, a))[0]!.reason).toBe('Regroup');
  });

  it('G4: batch imports a project, tasks, links and a sprint in one atomic call', async () => {
    const { store, counts } = harness(make());
    const operations: MemoryBatchOperation[] = [
      {
        action: 'create',
        clientRef: 'p',
        change: { kind: 'create', type: 'project', title: 'Import' },
      },
      { action: 'sprint_create', clientRef: 's', input: { projectId: '@p', name: 'Week 1' } },
    ];
    for (let index = 0; index < 49; index += 1) {
      operations.push({
        action: 'create',
        clientRef: `t${index}`,
        change: {
          kind: 'create',
          type: 'task',
          title: `Task ${index}`,
          parentProjectId: '@p',
          ...(index % 2 === 0 ? { sprintId: '@s' } : {}),
        },
      });
    }
    for (let index = 1; index < 49; index += 1) {
      operations.push({
        action: 'link',
        change: {
          kind: 'link',
          fromId: `@t${index}`,
          toId: `@t${index - 1}`,
          linkType: 'depends_on',
        },
      });
    }
    operations.push({ action: 'sprint_start', input: { sprintId: '@s' } });
    expect(operations).toHaveLength(100);
    const result = await store.commitBatch({ operations }, a);
    expect(result.atomic).toBe(true);
    expect(result.results.every((item) => item.ok)).toBe(true);
    expect(result.clientRefs.p!.ref).toBe('#1');
    expect(result.clientRefs.t0!.ref).toBe('IMP-2');
    expect((await counts(WS_A)).records).toBe(50);
    const sprint = await store.getSprint({ sprintId: result.clientRefs.s!.id }, a);
    expect(sprint.sprint.status).toBe('active');
    expect(sprint.tasks).toHaveLength(25);

    // The cap.
    await expectMemoryError(
      store.commitBatch({ operations: [...operations, operations[0]!] }, a),
      'validation_failed',
    );
  });

  it('G4: atomic batches roll back on a bad middle operation; non-atomic keep the rest', async () => {
    const { store, counts } = harness(make());
    const before = await counts(WS_A);
    const operations: MemoryBatchOperation[] = [
      { action: 'create', clientRef: 'p', change: { kind: 'create', type: 'project', title: 'P' } },
      { action: 'create', change: { kind: 'create', type: 'task', title: '' } },
      {
        action: 'create',
        change: { kind: 'create', type: 'task', title: 'Fine', parentProjectId: '@p' },
      },
    ];
    const error = await expectMemoryError(
      store.commitBatch({ operations }, a),
      'validation_failed',
    );
    expect(error.details).toMatchObject({ index: 1, action: 'create', field: 'title' });
    expect(error.message).toMatch(/Operation 1 \(create\)/);
    expect(await counts(WS_A)).toEqual(before);
    // The failed batch did not burn the numbers.
    const after = await store.commitChange({
      ...a,
      change: { kind: 'create', type: 'note', title: 'Next' },
    });
    expect(after.record.number).toBe(1);

    const partial = await store.commitBatch({ operations, atomic: false }, a);
    expect(partial.results.map((item) => item.ok)).toEqual([true, false, true]);
    const failed = partial.results[1]!;
    expect(failed.ok === false && failed.error.code).toBe('validation_failed');

    // Forward refs are refused, naming the ref.
    const forward = await expectMemoryError(
      store.commitBatch(
        {
          operations: [
            {
              action: 'create',
              change: { kind: 'create', type: 'task', title: 'T', parentProjectId: '@later' },
            },
            {
              action: 'create',
              clientRef: 'later',
              change: { kind: 'create', type: 'project', title: 'L' },
            },
          ],
        },
        a,
      ),
      'validation_failed',
    );
    expect(forward.message).toMatch(/@later/);
    expect(forward.details).toMatchObject({ index: 0 });
  });

  it('G7: links Agents and members, rejects non-members, filters by assignee', async () => {
    const memberId = '55555555-5555-4555-8555-555555555555';
    const backend = make();
    const store = new LocalMemoryStore(backend, {
      members: [{ userId: memberId, name: 'Ben' }],
    });
    const mk = async (title: string, assignee: unknown) =>
      (
        await store.commitChange({
          ...a,
          change: { kind: 'create', type: 'task', title, assignee: assignee as never },
        })
      ).record;
    const agentTask = await mk('Agent task', {
      agentConnectionId: AGENT_LOCAL,
      name: 'Claude Code',
    });
    expect(agentTask.fields.assignee).toBe('Claude Code');
    expect(agentTask.assigneeAgentConnectionId).toBe(AGENT_LOCAL);
    // A known Agent needs no name the second time.
    const again = await mk('Again', { agent_connection_id: AGENT_LOCAL });
    expect(again.fields.assignee).toBe('Claude Code');
    // An unseen Agent without a name is refused.
    await expectMemoryError(
      mk('Unknown', { agentConnectionId: 'someone-else' }),
      'validation_failed',
    );
    const memberTask = await mk('Member task', { userId: memberId });
    expect(memberTask).toMatchObject({ assigneeUserId: memberId, fields: { assignee: 'Ben' } });
    await expectMemoryError(
      mk('Not a member', { userId: '66666666-6666-4666-8666-666666666666' }),
      'validation_failed',
    );
    await expectMemoryError(
      mk('Both', { userId: memberId, agentConnectionId: 'x' }),
      'validation_failed',
    );
    const textTask = await mk('Text task', 'Riley');
    expect(textTask.assigneeAgentConnectionId).toBeNull();
    // The calling Agent (it has a connection id) wrote every task.
    const mine = await mk('Mine', { agentConnectionId: a.actor.agentConnectionId! });
    expect(mine.fields.assignee).toBe('Claude a');

    const ids = async (options: Parameters<typeof store.search>[0], ctx = a) =>
      (await store.search(options, ctx)).items.map((hit) => hit.record.id).sort();
    expect(await ids({ assigneeId: AGENT_LOCAL })).toEqual([agentTask.id, again.id].sort());
    expect(await ids({ assigneeId: memberId })).toEqual([memberTask.id]);
    expect(await ids({ assignedToMe: true })).toEqual([mine.id]);
    // A local Agent with no id: matched by name.
    expect(
      await ids({ assignedToMe: true }, { workspaceId: WS_A, actor: { name: 'riley' } } as never),
    ).toEqual([textTask.id]);
    // Text through fields.assignee drops the link; null clears.
    const cleared = await store.commitChange({
      ...a,
      change: {
        kind: 'update',
        id: agentTask.id,
        expectedRevision: 1,
        reason: 'Reassign',
        patch: { fields: { assignee: 'Someone' } },
      },
    });
    expect(cleared.record.assigneeAgentConnectionId).toBeNull();
    const none = await store.commitChange({
      ...a,
      change: {
        kind: 'update',
        id: again.id,
        expectedRevision: 1,
        reason: 'Unassign',
        patch: { assignee: null },
      },
    });
    expect(none.record.fields.assignee).toBeUndefined();
    expect(none.record.assigneeAgentConnectionId).toBeNull();

    const options = await store.listAssignees(a);
    expect(options).toEqual(
      expect.arrayContaining([
        { kind: 'member', id: memberId, name: 'Ben', taskCount: 1 },
        { kind: 'agent', id: a.actor.agentConnectionId, name: 'Claude a', taskCount: 1 },
        { kind: 'text', name: 'Riley', taskCount: 1 },
      ]),
    );
    // Only tasks have assignees.
    await expectMemoryError(
      store.commitChange({
        ...a,
        change: { kind: 'create', type: 'note', title: 'N', assignee: 'Riley' },
      }),
      'validation_failed',
    );
  });

  it('G8: no default priority, null clears, priority=none and priority sort', async () => {
    const { store, make: mk } = harness(make());
    const none = await mk(a, 'task', 'None');
    const low = await mk(a, 'task', 'Low', { fields: { priority: 'low' } });
    const urgent = await mk(a, 'task', 'Urgent', { fields: { priority: 'urgent' } });
    const high = await mk(a, 'task', 'High', { fields: { priority: 'high' } });
    expect(none.fields.priority).toBeUndefined();
    const cleared = await store.commitChange({
      ...a,
      change: {
        kind: 'update',
        id: high.id,
        expectedRevision: 1,
        reason: 'Not urgent any more',
        patch: { fields: { priority: null } },
      },
    });
    expect(cleared.record.fields.priority).toBeUndefined();
    const ids = async (options: Parameters<typeof store.search>[0]) =>
      (await store.search(options, a)).items.map((hit) => hit.record.id);
    expect((await ids({ priority: 'none' })).sort()).toEqual([none.id, high.id].sort());
    const sorted = await ids({ type: 'task', sort: 'priority' });
    expect(sorted.slice(0, 2)).toEqual([urgent.id, low.id]);
    expect(sorted.slice(2).sort()).toEqual([none.id, high.id].sort());
    // Paging through the priority sort keeps the order.
    const page1 = await store.search({ type: 'task', sort: 'priority', limit: 2 }, a);
    const page2 = await store.search(
      { type: 'task', sort: 'priority', limit: 2, cursor: page1.nextCursor },
      a,
    );
    expect([...page1.items, ...page2.items].map((hit) => hit.record.id)).toEqual(sorted);
  });

  it('hosted parity: assignee on the update change, board counts and order, scope all order', async () => {
    const { store, make: mk, commit } = harness(make());
    const project = await mk(a, 'project', 'Alpha');
    const other = await mk(a, 'project', 'Beta');
    const task = await mk(a, 'task', 'Pick me', { parentProjectId: project.id });

    // An assignee-only update, given on the change itself.
    const assigned = await commit(a, {
      kind: 'update',
      id: task.id,
      expectedRevision: 1,
      reason: 'Assign',
      assignee: 'Riley',
    });
    expect(assigned.record.fields.assignee).toBe('Riley');
    const both = await commit(a, {
      kind: 'update',
      id: task.id,
      expectedRevision: 2,
      reason: 'Assign and rename',
      patch: { title: 'Picked' },
      assignee: 'Sam',
    });
    expect(both.record).toMatchObject({ title: 'Picked', fields: { assignee: 'Sam' } });
    await expectMemoryError(
      commit(a, {
        kind: 'update',
        id: task.id,
        expectedRevision: 3,
        reason: 'Twice',
        patch: { assignee: 'A' },
        assignee: 'B',
      }),
      'validation_failed',
    );

    // The board shows one project but counts the whole sprint; priority orders a status.
    const sprint = await store.createSprint({ name: 'Shared' }, a);
    const low = await mk(a, 'task', 'Low', {
      parentProjectId: project.id,
      fields: { priority: 'low' },
    });
    const urgent = await mk(a, 'task', 'Urgent', {
      parentProjectId: project.id,
      fields: { priority: 'urgent' },
    });
    const elsewhere = await mk(a, 'task', 'Elsewhere', { parentProjectId: other.id });
    await store.assignSprint(
      { taskIds: [low.id, urgent.id, elsewhere.id], sprintId: sprint.id },
      a,
    );
    const board = await store.getBoard({ sprintId: sprint.id, projectId: project.id }, a);
    expect(board.sprint.counts.total).toBe(3);
    const notStarted = board.columns.find((column) => column.status === 'not_started')!;
    expect(notStarted.tasks.map((item) => item.task.id)).toEqual([urgent.id, low.id]);

    // Every sprint: workspace sprints first, then grouped by project.
    const projectSprint = await store.createSprint({ projectId: project.id, name: 'P1' }, a);
    const otherSprint = await store.createSprint({ projectId: other.id, name: 'P2' }, a);
    const later = await store.createSprint({ name: 'Later' }, a);
    const all = await store.listSprints(undefined, { scope: 'all' }, a);
    expect(all.slice(0, 2).map((item) => item.id)).toEqual([sprint.id, later.id]);
    const grouped = [projectSprint, otherSprint].sort((x, y) =>
      x.projectId! < y.projectId! ? -1 : 1,
    );
    expect(all.slice(2).map((item) => item.id)).toEqual(grouped.map((item) => item.id));
  });
});

describe('sqlite: version 1 databases upgrade in place', () => {
  it('backfills numbers, keys and Agent assignees, and keeps working', async () => {
    const path = join(tempDir(), 'old.db');
    // Build a version 1 database by hand.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path);
    const v1 = await import('./fixtures/memory-v1-schema.js');
    db.exec(v1.MEMORY_V1_SCHEMA);
    db.exec('PRAGMA user_version = 1');
    const at = (minute: number) => `2026-12-01T00:${String(minute).padStart(2, '0')}:00.000Z`;
    const insert = db.prepare(
      `INSERT INTO memory_records (id, workspace_id, type, title, status, fields, created_at, created_by_name,
         created_by_agent_connection_id, updated_at, updated_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Claude', ?, ?, 'Claude')`,
    );
    const rev = db.prepare(
      `INSERT INTO memory_record_revisions (id, record_id, workspace_id, revision, change_kind, snapshot,
         content_sha256, agent_connection_id, actor_name, created_at)
       VALUES (?, ?, ?, 1, 'create', '{}', 'x', ?, ?, ?)`,
    );
    const ids = {
      dev: 'a0000000-0000-4000-8000-000000000001',
      dev2: 'a0000000-0000-4000-8000-000000000002',
      task: 'a0000000-0000-4000-8000-000000000003',
      other: 'a0000000-0000-4000-8000-000000000004',
      sprint: 'a0000000-0000-4000-8000-000000000005',
    };
    const agent = '77777777-7777-4777-8777-777777777777';
    insert.run(ids.dev, WS_A, 'project', 'Development', 'active', '{}', at(1), agent, at(1));
    insert.run(ids.dev2, WS_A, 'project', 'Devops', 'active', '{}', at(2), agent, at(2));
    insert.run(
      ids.task,
      WS_A,
      'task',
      'Old task',
      'not_started',
      '{"priority":"medium","assignee":"claude code"}',
      at(3),
      agent,
      at(3),
    );
    insert.run(
      ids.other,
      WS_A,
      'task',
      'Text task',
      'not_started',
      '{"assignee":"Riley"}',
      at(3),
      null,
      at(3),
    );
    rev.run('r1', ids.dev, WS_A, agent, 'Claude Code', at(1));
    db.prepare(
      `INSERT INTO memory_links (id, workspace_id, from_id, to_id, link_type, created_at, created_by_name)
       VALUES ('l1', ?, ?, ?, 'contains', ?, 'Claude')`,
    ).run(WS_A, ids.dev, ids.task, at(4));
    db.prepare(
      `INSERT INTO memory_project_sprints (id, workspace_id, project_id, name, slug, status, position, created_at,
         created_by_name, updated_at, updated_by_name)
       VALUES (?, ?, ?, 'Week 1', 'week-1', 'active', 0, ?, 'Claude', ?, 'Claude')`,
    ).run(ids.sprint, WS_A, ids.dev, at(5), at(5));
    db.close();

    const store = new SqliteMemoryStore({ path, workspaceId: WS_A });
    const task = (await store.getRecord('DEV-3')).record;
    expect(task).toMatchObject({
      id: ids.task,
      number: 3,
      ref: 'DEV-3',
      assigneeAgentConnectionId: agent,
      // Existing data keeps its priority and text.
      fields: { priority: 'medium', assignee: 'claude code' },
    });
    expect((await store.getRecord(ids.dev2)).record.key).toBe('DEV2');
    // Ties on created_at break by id.
    expect((await store.getRecord(ids.other)).record).toMatchObject({
      number: 4,
      assigneeAgentConnectionId: null,
    });
    const sprints = await store.listSprints(ids.dev);
    expect(sprints[0]).toMatchObject({
      id: ids.sprint,
      label: 'Current',
      mergedIntoSprintId: null,
    });
    // New writes continue the numbering, and workspace sprints work.
    const next = await store.commitChange({
      change: { kind: 'create', type: 'note', title: 'New' },
    });
    expect(next.record.number).toBe(5);
    const ws = await store.createSprint({ name: 'MVP' });
    expect(ws.projectId).toBeNull();
    await store.close();

    // Reopening is a no-op.
    const again = new SqliteMemoryStore({ path, workspaceId: WS_A });
    expect((await again.getRecord('#5')).record.title).toBe('New');
    await again.close();
    const check = new DatabaseSync(path);
    expect(
      (check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
    ).toBe(MEMORY_SQLITE_SCHEMA_VERSION);
    check.close();
  });
});
