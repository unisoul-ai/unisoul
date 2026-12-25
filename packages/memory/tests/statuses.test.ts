import { describe, expect, it } from 'vitest';
import {
  allowedTaskStatuses,
  boardView,
  callMemoryTool,
  defaultTaskStatusForProject,
  getStatusCategory,
  isFinishedTaskStatus,
  MEMORY_TASK_STATUSES,
  memoryToolDefinitions,
  mergeStatusColumns,
  normalizeProjectStatuses,
  normalizeStatus,
  projectStatusColumns,
  resolveProjectStatuses,
  sprintCounts,
  sprintDetailView,
  type MemoryRecord,
  type MemoryTaskStatusDefinition,
} from '../src/index.js';
import { BACKENDS, expectMemoryError, fixtureA as a, harness } from './helpers.js';

const PROSPECTING: MemoryTaskStatusDefinition[] = [
  { key: 'not_contacted', label: 'Not contacted', category: 'todo' },
  { key: 'contacted', label: 'Contacted', category: 'active', tone: 'info' },
  { key: 'followed_up', label: 'Followed up', category: 'active' },
  { key: 'replied', label: 'Replied', category: 'waiting' },
  { key: 'booked', label: 'Booked', category: 'done', tone: 'success' },
  { key: 'closed_lost', label: 'Closed lost', category: 'done' },
];
const KEYS = PROSPECTING.map(({ key }) => key);
const project = { fields: { statuses: PROSPECTING } };

describe('status helpers', () => {
  it('keep the default statuses, order and categories without a definition', () => {
    for (const none of [undefined, null, {}, { fields: {} }, { fields: { statuses: [] } }]) {
      expect(allowedTaskStatuses(none)).toEqual([...MEMORY_TASK_STATUSES]);
      expect(projectStatusColumns(none).map(({ status }) => status)).toEqual([
        ...MEMORY_TASK_STATUSES,
      ]);
      expect(resolveProjectStatuses(none).map(({ category }) => category)).toEqual([
        'todo',
        'active',
        'waiting',
        'waiting',
        'done',
      ]);
      expect(defaultTaskStatusForProject(none)).toBe('not_started');
    }
    expect(MEMORY_TASK_STATUSES.filter((status) => isFinishedTaskStatus(status))).toEqual([
      'done',
      'archived',
    ]);
  });

  it('follow the project definition', () => {
    expect(allowedTaskStatuses(project)).toEqual([...KEYS, 'archived']);
    expect(getStatusCategory('replied', project)).toBe('waiting');
    expect(getStatusCategory('archived', project)).toBeNull();
    expect(getStatusCategory('nonsense', project)).toBeNull();
    expect([...KEYS, 'archived'].filter((key) => isFinishedTaskStatus(key, project))).toEqual([
      'booked',
      'closed_lost',
      'archived',
    ]);
    // A default name means what the project says it means.
    const odd = { fields: { statuses: [{ key: 'done', label: 'Called', category: 'waiting' }] } };
    expect(isFinishedTaskStatus('done', odd)).toBe(false);
  });

  it('default a new task to the first todo status, else the first status', () => {
    expect(defaultTaskStatusForProject(project)).toBe('not_contacted');
    expect(
      defaultTaskStatusForProject({ fields: { statuses: [PROSPECTING[1], PROSPECTING[0]] } }),
    ).toBe('not_contacted');
    expect(
      defaultTaskStatusForProject({ fields: { statuses: [PROSPECTING[4], PROSPECTING[1]] } }),
    ).toBe('booked');
  });

  it('merge columns: defaults, then each project in order, then archived', () => {
    const other = {
      fields: {
        statuses: [
          { key: 'done', label: 'Shipped', category: 'done' },
          { key: 'contacted', label: 'Rang', category: 'done' },
          { key: 'review', label: 'Review', category: 'active' },
        ],
      },
    };
    const columns = mergeStatusColumns([project, null, other]);
    expect(columns.map(({ status }) => status)).toEqual([
      'not_started',
      'in_progress',
      'waiting',
      'on_hold',
      'done',
      ...KEYS,
      'review',
      'archived',
    ]);
    expect(columns.find(({ status }) => status === 'done')?.label).toBe('Done');
    expect(columns.find(({ status }) => status === 'contacted')?.label).toBe('Contacted');
  });

  it('count by category, and safely for a status named like an Object member', () => {
    expect(
      sprintCounts([
        { status: 'done', count: 1 },
        { status: 'archived', count: 2 },
        { status: 'booked', count: 3, category: 'done' },
        { status: 'constructor', count: 4, category: 'active' },
      ]),
    ).toEqual({
      total: 10,
      done: 4,
      unfinished: 4,
      byStatus: { done: 1, archived: 2, booked: 3, constructor: 4 },
    });
  });
});

describe('fields.statuses validation', () => {
  const entry = PROSPECTING[0]!;

  it('trims text and keeps order', () => {
    expect(normalizeProjectStatuses([{ ...entry, label: ' New ', tone: ' info ' }])).toEqual([
      { ...entry, label: 'New', tone: 'info' },
    ]);
    expect(normalizeProjectStatuses(PROSPECTING)).toEqual(PROSPECTING);
  });

  it.each<[string, unknown]>([
    ['text', 'todo'],
    ['an empty list', []],
    ['21 statuses', Array.from({ length: 21 }, (_, n) => ({ ...entry, key: `s${n}` }))],
    ['an entry that is not an object', ['todo']],
    ['a hole in the list', new Array(1)],
    ['an unknown property', [{ ...entry, colour: 'red' }]],
    ['no key', [{ label: 'x', category: 'todo' }]],
    ['an empty key', [{ ...entry, key: '' }]],
    ['capitals', [{ ...entry, key: 'Contacted' }]],
    ['a hyphen', [{ ...entry, key: 'not-contacted' }]],
    ['a space', [{ ...entry, key: 'not contacted' }]],
    ['__proto__', [{ ...entry, key: '__proto__' }]],
    ['a long key', [{ ...entry, key: 'a'.repeat(41) }]],
    ['a duplicate key', [entry, { ...entry, label: 'Again' }]],
    ['archived', [entry, { key: 'archived', label: 'Gone', category: 'done' }]],
    ['no label', [{ key: 'x', category: 'todo' }]],
    ['a blank label', [{ ...entry, label: '  ' }]],
    ['a long label', [{ ...entry, label: 'a'.repeat(61) }]],
    ['no category', [{ key: 'x', label: 'x' }]],
    ['an unknown category', [{ ...entry, category: 'archived' }]],
    ['a blank tone', [{ ...entry, tone: '' }]],
    ['a long tone', [{ ...entry, tone: 'a'.repeat(41) }]],
  ])('rejects %s', (_name, value) => {
    expect(() => normalizeProjectStatuses(value)).toThrow(/fields\.statuses/);
  });

  it('names the allowed statuses for the project', () => {
    expect(() => normalizeStatus('task', 'in_progress', project)).toThrow(
      'status for a task in this project must be one of: not_contacted, contacted, followed_up, replied, booked, closed_lost, archived.',
    );
    expect(() => normalizeStatus('task', 'booked')).toThrow(
      'status for a task must be one of: not_started, in_progress, waiting, on_hold, done, archived.',
    );
    expect(() => normalizeStatus('task', 'archived', project)).toThrow(/set by archiving/);
  });
});

describe('memory tool schemas', () => {
  it('take status as text and name the defaults', () => {
    for (const tool of memoryToolDefinitions()) {
      const { status } = (
        tool.inputSchema as unknown as { properties: Record<string, Record<string, unknown>> }
      ).properties;
      expect(status).toMatchObject({ type: 'string' });
      expect(status).not.toHaveProperty('enum');
      expect(status!.description).toContain('not_started, in_progress, waiting, on_hold, done');
    }
  });
});

describe.each(BACKENDS)('custom task statuses ($name)', (kind) => {
  async function setup() {
    const h = harness(kind.make());
    const prospects = await h.make(a, 'project', 'Prospects', {
      fields: { statuses: PROSPECTING },
    });
    const dev = await h.make(a, 'project', 'Development');
    const task = (title: string, parentProjectId?: string, status?: string, sprintId?: string) =>
      h.make(a, 'task', title, {
        ...(parentProjectId ? { parentProjectId } : {}),
        ...(status ? { status } : {}),
        ...(sprintId ? { sprintId } : {}),
      });
    const read = async (id: string) => (await h.store.getRecord(id, a)).record;
    const update = async (record: MemoryRecord, patch: Record<string, unknown>) =>
      (
        await h.commit(a, {
          kind: 'update',
          id: record.id,
          expectedRevision: (await read(record.id)).revision,
          reason: 'Test',
          patch,
        })
      ).record;
    const archive = (id: string, kind: 'archive' | 'unarchive' = 'archive') =>
      h.commit(a, { kind, id, reason: 'Test' });
    return { ...h, prospects, dev, task, read, update, archive };
  }

  it('creates and updates tasks with their project’s statuses only', async () => {
    const { prospects, dev, task, update } = await setup();
    const acme = await task('Acme', prospects.id);
    expect(acme.status).toBe('not_contacted');
    expect((await update(acme, { status: 'followed_up' })).status).toBe('followed_up');
    expect((await task('Globex', prospects.id, 'booked')).status).toBe('booked');

    const error = await expectMemoryError(update(acme, { status: 'done' }), 'validation_failed');
    expect(error.message).toContain('not_contacted, contacted, followed_up');
    await expectMemoryError(task('No', prospects.id, 'in_progress'), 'validation_failed');
    await expectMemoryError(task('No', prospects.id, 'archived'), 'validation_failed');
    await expectMemoryError(update(acme, { status: 'archived' }), 'validation_failed');

    // Projects without a definition, and tasks without a project, are as before.
    for (const parent of [dev.id, undefined]) {
      const plain = await task('Plain', parent);
      expect(plain.status).toBe('not_started');
      expect((await update(plain, { status: 'on_hold' })).status).toBe('on_hold');
      await expectMemoryError(update(plain, { status: 'booked' }), 'validation_failed');
      await expectMemoryError(task('No', parent, 'booked'), 'validation_failed');
    }
  });

  it('only takes statuses on a project', async () => {
    const { make, task, dev, update } = await setup();
    for (const type of ['note', 'decision', 'task'] as const) {
      await expectMemoryError(
        make(a, type, 'No', { fields: { statuses: PROSPECTING } }),
        'validation_failed',
      );
    }
    const plain = await task('Plain', dev.id);
    await expectMemoryError(update(plain, { fields: { statuses: null } }), 'validation_failed');
  });

  it('refuses to drop a status in use, and drops it once it is free', async () => {
    const { prospects, task, update, read } = await setup();
    const acme = await task('Acme', prospects.id, 'replied');
    await task('Globex', prospects.id, 'replied');
    await task('Initech', prospects.id, 'contacted');
    const without = (...keys: string[]) => ({
      fields: { statuses: PROSPECTING.filter(({ key }) => !keys.includes(key)) },
    });

    const error = await expectMemoryError(
      update(prospects, without('replied', 'contacted', 'booked')),
      'validation_failed',
    );
    expect(error.message).toContain('replied (2 tasks)');
    expect(error.message).toContain('contacted (1 task)');
    expect(error.message).not.toContain('booked');
    expect(error.details).toMatchObject({ inUse: { replied: 2, contacted: 1 } });
    expect((await read(prospects.id)).fields.statuses).toEqual(PROSPECTING);

    // Unused ones go, and others can be renamed, recoloured and reordered.
    await update(prospects, without('booked'));
    const reordered = [...PROSPECTING].reverse().map((s) => ({ ...s, label: `${s.label}!` }));
    await update(prospects, { fields: { statuses: reordered } });
    expect((await read(prospects.id)).fields.statuses).toEqual(reordered);
    expect((await read(acme.id)).status).toBe('replied');
  });

  it('checks tasks when a project starts or stops defining statuses', async () => {
    const { prospects, dev, task, update } = await setup();
    const acme = await task('Acme', prospects.id);
    const clear = { fields: { statuses: null } };
    const error = await expectMemoryError(update(prospects, clear), 'validation_failed');
    expect(error.message).toContain('not_contacted (1 task)');

    const code = await task('Code', dev.id);
    await expectMemoryError(
      update(dev, { fields: { statuses: PROSPECTING } }),
      'validation_failed',
    );
    await update(code, { status: 'done' });
    await update(dev, {
      fields: { statuses: [...PROSPECTING, { key: 'done', label: 'Done', category: 'done' }] },
    });

    const mixed = [...PROSPECTING, { key: 'waiting', label: 'Waiting', category: 'waiting' }];
    await update(prospects, { fields: { statuses: mixed } });
    await update(acme, { status: 'waiting' });
    expect((await update(prospects, clear)).fields).toEqual({});
    expect((await task('Default again', prospects.id)).status).toBe('not_started');
  });

  it('lets archived tasks go, and unarchives them to a status that still exists', async () => {
    const { prospects, task, update, read, archive } = await setup();
    const kept = await task('Kept', prospects.id, 'booked');
    const lost = await task('Lost', prospects.id, 'closed_lost');
    await archive(kept.id);
    await archive(lost.id);
    expect((await read(lost.id)).status).toBe('archived');
    await update(prospects, {
      fields: { statuses: PROSPECTING.filter(({ key }) => key !== 'closed_lost') },
    });
    await archive(kept.id, 'unarchive');
    await archive(lost.id, 'unarchive');
    expect((await read(kept.id)).status).toBe('booked');
    expect((await read(lost.id)).status).toBe('not_contacted');
  });

  it('refuses a move that strands a status, unless the call picks a new one', async () => {
    const { store, commit, prospects, dev, task, read } = await setup();
    const acme = await task('Acme', prospects.id, 'booked');
    const move = (toId: string, fromId: string, extra: Record<string, unknown> = {}) =>
      commit(a, {
        kind: 'link',
        linkType: 'contains',
        fromId,
        toId,
        replaceParent: true,
        ...extra,
      });

    const error = await expectMemoryError(move(acme.id, dev.id), 'validation_failed');
    expect(error.message).toContain('"Development"');
    expect(error.message).toContain('not_started, in_progress, waiting, on_hold, done');
    expect((await store.getParentProjects([acme.id], a)).get(acme.id)?.id).toBe(prospects.id);
    await expectMemoryError(move(acme.id, dev.id, { status: 'replied' }), 'validation_failed');

    await move(acme.id, dev.id, { status: 'done', reason: 'Won' });
    expect(await read(acme.id)).toMatchObject({ status: 'done', revision: 2 });
    expect((await store.getHistory(acme.id, {}, a))[0]).toMatchObject({
      changeKind: 'update',
      reason: 'Won',
    });
    expect((await store.getParentProjects([acme.id], a)).get(acme.id)?.id).toBe(dev.id);

    // A status both sides use moves as it always did, with no task revision.
    const loose = await task('Loose', undefined, 'waiting');
    await move(loose.id, dev.id);
    expect((await read(loose.id)).revision).toBe(1);

    // Joining a project from nowhere follows the same rule.
    const lead = await task('Lead');
    await expectMemoryError(move(lead.id, prospects.id), 'validation_failed');
    await move(lead.id, prospects.id, { status: 'not_contacted' });
    expect((await read(lead.id)).status).toBe('not_contacted');
  });

  it('applies the same rule when a task leaves its project', async () => {
    const { commit, prospects, task, read, make } = await setup();
    const acme = await task('Acme', prospects.id);
    const unlink = (toId: string, status?: string) =>
      commit(a, {
        kind: 'unlink',
        linkType: 'contains',
        fromId: prospects.id,
        toId,
        reason: 'Out',
        ...(status ? { status } : {}),
      });
    await expectMemoryError(unlink(acme.id), 'validation_failed');
    await unlink(acme.id, 'not_started');
    expect((await read(acme.id)).status).toBe('not_started');

    // status is only for a task changing project.
    const note = await make(a, 'note', 'Note', { parentProjectId: prospects.id });
    await expectMemoryError(unlink(note.id, 'active'), 'validation_failed');
    await expectMemoryError(
      commit(a, {
        kind: 'link',
        linkType: 'related_to',
        fromId: prospects.id,
        toId: acme.id,
        status: 'done',
      }),
      'validation_failed',
    );
    await unlink(note.id);
  });

  it('searches by a custom status, with or without a type', async () => {
    const { store, prospects, task } = await setup();
    const acme = await task('Acme', prospects.id, 'followed_up');
    await task('Code');
    for (const options of [{}, { type: 'task' as const }, { projectId: prospects.id }]) {
      const { items } = await store.search({ ...options, status: 'followed_up' }, a);
      expect(items.map(({ record }) => record.id)).toEqual([acme.id]);
    }
    const viaTool = await callMemoryTool(
      store,
      'read',
      { action: 'search', status: 'followed_up' },
      a,
    );
    expect(viaTool.ok && (viaTool.payload.items as unknown[]).length).toBe(1);

    const error = await expectMemoryError(store.search({ status: 'nope' }, a), 'validation_failed');
    expect(error.message).toContain('followed_up');
    await expectMemoryError(
      store.search({ type: 'note', status: 'followed_up' }, a),
      'validation_failed',
    );
  });

  it('boards one project by its own statuses, archived last', async () => {
    const { store, prospects, task, archive } = await setup();
    const sprint = await store.createSprint({ projectId: prospects.id, name: 'Outreach' }, a);
    await task('Acme', prospects.id, 'booked', sprint.id);
    const gone = await task('Gone', prospects.id, 'contacted', sprint.id);
    await archive(gone.id);
    const board = await store.getBoard({ sprintId: sprint.id }, a);
    expect(board.columns.map(({ tasks, ...column }) => ({ ...column, n: tasks.length }))).toEqual([
      ...PROSPECTING.map(({ key, ...rest }) => ({
        status: key,
        ...rest,
        n: key === 'booked' ? 1 : 0,
      })),
      { status: 'archived', label: 'Archived', n: 1 },
    ]);
    expect(board.sprint.counts).toEqual({
      total: 2,
      done: 1,
      unfinished: 0,
      byStatus: { booked: 1, archived: 1 },
    });
    expect((boardView(board).columns as unknown[])[1]).toEqual({
      status: 'contacted',
      label: 'Contacted',
      category: 'active',
      tone: 'info',
      count: 0,
      tasks: [],
    });
    const detail = sprintDetailView(await store.getSprint({ sprintId: sprint.id }, a));
    expect(Object.keys(detail.tasks_by_status as object)).toEqual([...KEYS, 'archived']);
  });

  it('boards a default project with the same six columns as before', async () => {
    const { store, dev, task } = await setup();
    const sprint = await store.createSprint({ projectId: dev.id, name: 'Build' }, a);
    await task('Code', dev.id, 'done', sprint.id);
    const board = await store.getBoard({ sprintId: sprint.id }, a);
    expect(board.columns.map(({ status, tasks }) => [status, tasks.length])).toEqual(
      MEMORY_TASK_STATUSES.map((status) => [status, status === 'done' ? 1 : 0]),
    );
    const detail = sprintDetailView(await store.getSprint({ sprintId: sprint.id }, a));
    expect(Object.keys(detail.tasks_by_status as object)).toEqual([...MEMORY_TASK_STATUSES]);
  });

  it('merges the statuses of every project in a workspace sprint', async () => {
    const { store, make, prospects, dev, task } = await setup();
    const hiring = await make(a, 'project', 'Hiring', {
      fields: {
        statuses: [
          { key: 'applied', label: 'Applied', category: 'todo' },
          { key: 'replied', label: 'Answered', category: 'done' },
        ],
      },
    });
    await make(a, 'project', 'Unrelated', {
      fields: { statuses: [{ key: 'unrelated', label: 'Unrelated', category: 'todo' }] },
    });
    const sprint = await store.createSprint({ name: 'Everything' }, a);
    // The newer project's task comes first; the older project's columns still lead.
    const applied = await task('Applied', hiring.id, undefined, sprint.id);
    const hired = await task('Hired', hiring.id, 'replied', sprint.id);
    const replied = await task('Acme', prospects.id, 'replied', sprint.id);
    const code = await task('Code', dev.id, 'in_progress', sprint.id);
    const loose = await task('Loose', undefined, 'done', sprint.id);

    const board = await store.getBoard({ sprintId: sprint.id }, a);
    expect(board.columns.map(({ status }) => status)).toEqual([
      'not_started',
      'in_progress',
      'waiting',
      'on_hold',
      'done',
      ...KEYS,
      'applied',
      'archived',
    ]);
    const ids = (status: string) =>
      board.columns
        .find((column) => column.status === status)!
        .tasks.map((entry) => entry.task.id)
        .sort();
    expect(ids('replied')).toEqual([hired.id, replied.id].sort());
    expect(ids('applied')).toEqual([applied.id]);
    expect(ids('in_progress')).toEqual([code.id]);
    expect(ids('done')).toEqual([loose.id]);
    // The same key is finished in Hiring and unfinished in Prospects.
    expect(board.sprint.counts).toMatchObject({ total: 5, done: 2, unfinished: 3 });

    // Filtered to one project, the board is that project's.
    const own = await store.getBoard({ sprintId: sprint.id, projectId: prospects.id }, a);
    expect(own.columns.map(({ status }) => status)).toEqual([...KEYS, 'archived']);
    expect(own.sprint.counts.total).toBe(5);
  });

  it('completes a sprint by category', async () => {
    const { store, prospects, task, archive, read } = await setup();
    const sprint = await store.createSprint({ projectId: prospects.id, name: 'Outreach' }, a);
    await store.startSprint({ sprintId: sprint.id }, a);
    const tasks: Record<string, MemoryRecord> = {};
    for (const key of KEYS) tasks[key] = await task(key, prospects.id, key, sprint.id);
    const gone = await task('Gone', prospects.id, 'contacted', sprint.id);
    await archive(gone.id);
    const open = KEYS.slice(0, 4).map((key) => tasks[key]!.id);

    const [listed] = await store.listSprints(prospects.id, {}, a);
    expect(listed!.counts).toMatchObject({ total: 7, done: 2, unfinished: 4 });
    const preview = await store.previewSprintCompletion(sprint.id, a);
    expect(preview.unfinishedTasks.map(({ id }) => id).sort()).toEqual([...open].sort());

    const result = await store.completeSprint({ sprintId: sprint.id, unfinishedTo: 'backlog' }, a);
    if (!result.completed) throw new Error('expected completion');
    expect([...result.movedTaskIds].sort()).toEqual([...open].sort());
    expect(result.stats).toMatchObject({
      total: 7,
      done: 2,
      unfinished: 4,
      by_status: { ...Object.fromEntries(KEYS.map((key) => [key, 1])), archived: 1 },
    });
    expect((await read(tasks.booked!.id)).sprintId).toBe(sprint.id);
    expect((await read(tasks.replied!.id)).sprintId ?? null).toBeNull();
  });

  it('runs the workflow through the tools, status on a move included', async () => {
    const { store, dev } = await setup();
    const result = await callMemoryTool(
      store,
      'write',
      {
        action: 'batch',
        operations: [
          {
            action: 'create',
            client_ref: 'p',
            type: 'project',
            title: 'Leads',
            fields: { statuses: PROSPECTING },
          },
          {
            action: 'create',
            client_ref: 't',
            type: 'task',
            title: 'Acme',
            parent_project_id: '@p',
            status: 'contacted',
          },
          {
            action: 'link',
            from_id: dev.id,
            to_id: '@t',
            link_type: 'contains',
            replace_parent: true,
            status: 'in_progress',
          },
          {
            action: 'unlink',
            from_id: dev.id,
            to_id: '@t',
            link_type: 'contains',
            reason: 'Out',
            status: 'done',
          },
        ],
      },
      a,
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const { items } = await store.search({ query: 'Acme' }, a);
    expect(items[0]!.record).toMatchObject({ status: 'done', revision: 3 });
  });
});
