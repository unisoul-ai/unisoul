import { readFileSync } from 'node:fs';
import {
  InMemoryMemoryStore,
  MEMORY_SPRINT_LIMITS,
  MEMORY_SPRINT_STATUSES,
  MEMORY_TASK_PRIORITIES,
  MEMORY_TASK_STATUS_CATEGORIES,
  MEMORY_TASK_STATUSES,
  type MemoryBoard,
} from '@unisoul-ai/memory';
import { describe, expect, it } from 'vitest';
import {
  isSprintView,
  SPRINT_VIEW_PRIORITIES,
  SPRINT_VIEW_SPRINT_STATUSES,
  SPRINT_VIEW_STATUS_CATEGORIES,
  SPRINT_VIEW_STATUSES,
  SPRINT_VIEW_V1_SCHEMA,
  toSprintView,
  type SprintBoardInput,
  type SprintBoardTaskInput,
  type SprintView,
} from '../src/index.js';
import { validateJsonSchema } from './json-schema.js';

const schemaFile = JSON.parse(
  readFileSync(new URL('../schema/sprint-view.v1.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

const AS_OF = '2026-12-21T04:00:00.000Z';

function task(
  id: string,
  status: string,
  extra: Partial<SprintBoardTaskInput['task']> = {},
): SprintBoardTaskInput {
  return {
    task: { id, title: `Task ${id}`, status, ref: `DEV-${id}`, fields: {}, ...extra },
    project: { title: 'Development', ref: '#1' },
  };
}

function board(overrides: Partial<SprintBoardInput> = {}): SprintBoardInput {
  return {
    sprint: {
      id: 'sprint-1',
      name: 'Sprint 1',
      status: 'active',
      label: 'Current',
      startsOn: '2026-12-14',
      endsOn: '2026-12-28',
      goal: 'Ship the board',
      counts: { total: 4, byStatus: { not_started: 1, in_progress: 2, done: 1 } },
    },
    columns: [
      { status: 'not_started', tasks: [task('1', 'not_started')] },
      { status: 'in_progress', tasks: [task('2', 'in_progress'), task('3', 'in_progress')] },
      { status: 'waiting', tasks: [] },
      { status: 'on_hold', tasks: [] },
      { status: 'done', tasks: [task('4', 'done')] },
      { status: 'archived', tasks: [] },
    ],
    tasksTruncated: false,
    ...overrides,
  };
}

function expectValid(view: SprintView): void {
  // Through JSON, as it travels in a tool result.
  expect(validateJsonSchema(schemaFile, JSON.parse(JSON.stringify(view)))).toEqual([]);
}

describe('SprintView v1 schema', () => {
  it('is the same document in schema/sprint-view.v1.json and SPRINT_VIEW_V1_SCHEMA', () => {
    expect(schemaFile).toEqual(SPRINT_VIEW_V1_SCHEMA);
  });

  it('rejects a view with a missing field, an extra field or a wrong value', () => {
    const view = JSON.parse(JSON.stringify(toSprintView(board(), { asOf: AS_OF })));
    expect(validateJsonSchema(schemaFile, view)).toEqual([]);

    const { truncated: _truncated, ...missing } = view;
    expect(validateJsonSchema(schemaFile, missing)).toEqual(['$: missing truncated']);
    expect(validateJsonSchema(schemaFile, { ...view, workspaceId: 'w' })).toEqual([
      '$: unexpected workspaceId',
    ]);
    expect(validateJsonSchema(schemaFile, { ...view, schemaVersion: 2 })).toEqual([
      '$.schemaVersion: expected 1',
    ]);
    expect(validateJsonSchema(schemaFile, { ...view, emptyReason: 'other' })).not.toEqual([]);
    expect(validateJsonSchema(schemaFile, { ...view, asOf: 'yesterday' })).not.toEqual([]);
    expect(validateJsonSchema(schemaFile, { ...view, columns: [] })).not.toEqual([]);
  });
});

describe('toSprintView', () => {
  it('maps a board to the v1 contract', () => {
    const view = toSprintView(board(), { asOf: AS_OF });
    expectValid(view);
    expect(view.schemaVersion).toBe(1);
    expect(view.asOf).toBe(AS_OF);
    expect(view.sprint).toEqual({
      id: 'sprint-1',
      name: 'Sprint 1',
      label: 'current',
      status: 'active',
      startsOn: '2026-12-14',
      endsOn: '2026-12-28',
      goal: 'Ship the board',
    });
    expect(view.project).toBeNull();
    expect(view.totals).toEqual({
      all: 4,
      byStatus: { not_started: 1, in_progress: 2, waiting: 0, on_hold: 0, done: 1, archived: 0 },
    });
    expect(view.truncated).toBe(false);
    expect(view.limit).toBeNull();
    expect(view.emptyReason).toBeNull();
  });

  it('lists the six statuses in board order with human labels', () => {
    // Columns given out of order and without labels, some missing, one not a default.
    const view = toSprintView(
      board({
        columns: [
          { status: 'done', tasks: [task('4', 'done')] },
          { status: 'blocked', tasks: [task('9', 'blocked')] },
          { status: 'not_started', tasks: [task('1', 'not_started')] },
        ],
      }),
      { asOf: AS_OF },
    );
    expectValid(view);
    expect(view.columns.map(({ status, label }) => [status, label])).toEqual([
      ['not_started', 'Not started'],
      ['in_progress', 'In progress'],
      ['waiting', 'Waiting'],
      ['on_hold', 'On hold'],
      ['done', 'Done'],
      ['blocked', 'Blocked'],
      ['archived', 'Archived'],
    ]);
    expect(view.columns.map((column) => column.tasks.map((item) => item.id))).toEqual([
      ['1'],
      [],
      [],
      [],
      ['4'],
      ['9'],
      [],
    ]);
  });

  it('uses labelled columns as they come, with category and tone where they add something', () => {
    const view = toSprintView(
      board({
        sprint: { ...board().sprint, counts: { total: 3, byStatus: { booked: 2, elsewhere: 1 } } },
        columns: [
          { status: 'done', label: 'Done', category: 'done', tasks: [] },
          { status: 'booked', label: 'Booked', category: 'done', tasks: [task('1', 'booked')] },
          { status: 'waiting', label: 'Their turn', category: 'active', tone: 'info', tasks: [] },
          { status: 'archived', label: 'Archived', tasks: [] },
        ],
      }),
      { asOf: AS_OF },
    );
    expectValid(view);
    expect(isSprintView(view)).toBe(true);
    expect(view.columns.map(({ tasks, ...column }) => ({ ...column, n: tasks.length }))).toEqual([
      { status: 'done', label: 'Done', count: 0, n: 0 },
      { status: 'booked', label: 'Booked', category: 'done', count: 2, n: 1 },
      {
        status: 'waiting',
        label: 'Their turn',
        category: 'active',
        tone: 'info',
        count: 0,
        n: 0,
      },
      { status: 'archived', label: 'Archived', count: 0, n: 0 },
    ]);
    // A status counted in the sprint but not on this board stays in the totals.
    expect(view.totals.byStatus).toEqual({
      booked: 2,
      elsewhere: 1,
      done: 0,
      waiting: 0,
      archived: 0,
    });
  });

  it('keeps within 24 columns without losing a task', () => {
    const wide = (filled: number) => {
      const keys = Array.from({ length: 30 }, (_, n) => `s${n}`);
      return toSprintView(
        board({
          sprint: {
            ...board().sprint,
            counts: {
              total: filled + 1,
              byStatus: {
                ...Object.fromEntries(keys.slice(0, filled).map((key) => [key, 1])),
                archived: 1,
              },
            },
          },
          columns: [
            ...keys.map((status, n) => ({
              status,
              label: status,
              category: 'active',
              tasks: n < filled ? [task(`t${n}`, status)] : [],
            })),
            { status: 'archived', label: 'Archived', tasks: [task('gone', 'archived')] },
          ],
        }),
        { asOf: AS_OF },
      );
    };
    const tasksOn = (view: SprintView) => view.columns.flatMap(({ tasks }) => tasks);
    const sum = (view: SprintView) =>
      Object.values(view.totals.byStatus).reduce((total, count) => total + count, 0);

    // Empty columns give way first.
    const some = wide(10);
    expectValid(some);
    expect(some.columns).toHaveLength(24);
    expect(tasksOn(some)).toHaveLength(11);
    expect(some.columns.some(({ label }) => label === 'Other')).toBe(false);

    // Then the last ones share a column, and archived stays last.
    const all = wide(30);
    expectValid(all);
    expect(isSprintView(all)).toBe(true);
    expect(all.columns).toHaveLength(24);
    expect(all.columns.slice(-2).map(({ label, count }) => [label, count])).toEqual([
      ['Other', 8],
      ['Archived', 1],
    ]);
    expect(tasksOn(all)).toHaveLength(31);
    expect(tasksOn(all).find(({ id }) => id === 't29')?.status).toBe('s29');
    expect(sum(all)).toBe(all.totals.all);
  });

  it('keeps the same statuses, sprint statuses and priorities as @unisoul-ai/memory', () => {
    expect(SPRINT_VIEW_STATUS_CATEGORIES).toEqual(MEMORY_TASK_STATUS_CATEGORIES);
    expect(SPRINT_VIEW_STATUSES).toEqual(MEMORY_TASK_STATUSES);
    expect(SPRINT_VIEW_SPRINT_STATUSES).toEqual(MEMORY_SPRINT_STATUSES);
    expect(SPRINT_VIEW_PRIORITIES).toEqual(MEMORY_TASK_PRIORITIES);
  });

  it('takes counts and totals from the sprint counts, not from the task list', () => {
    const view = toSprintView(
      board({
        sprint: {
          ...board().sprint,
          counts: { total: 750, byStatus: { not_started: 600, in_progress: 100, done: 50 } },
        },
        tasksTruncated: true,
      }),
      { asOf: AS_OF, limit: 500 },
    );
    expectValid(view);
    expect(view.columns.map((column) => column.count)).toEqual([600, 100, 0, 0, 50, 0]);
    expect(view.columns.map((column) => column.tasks.length)).toEqual([1, 2, 0, 0, 1, 0]);
    expect(view.totals.all).toBe(750);
    expect(view.totals.byStatus.not_started).toBe(600);
    expect(view.truncated).toBe(true);
    expect(view.limit).toBe(500);
    expect(view.emptyReason).toBeNull();
  });

  it('reports a limit without truncation, and no limit when none is given', () => {
    expect(toSprintView(board(), { asOf: AS_OF, limit: 500 })).toMatchObject({
      truncated: false,
      limit: 500,
    });
    expect(toSprintView(board({ tasksTruncated: true }), { asOf: AS_OF })).toMatchObject({
      truncated: true,
      limit: null,
    });
    expect(toSprintView(board(), { asOf: AS_OF, limit: -1 }).limit).toBeNull();
  });

  it('marks a sprint with no tasks as sprint_empty', () => {
    const view = toSprintView(
      board({
        sprint: { ...board().sprint, counts: { total: 0, byStatus: {} } },
        columns: MEMORY_TASK_STATUSES.map((status) => ({ status, tasks: [] })),
      }),
      { asOf: AS_OF },
    );
    expectValid(view);
    expect(view.sprint?.id).toBe('sprint-1');
    expect(view.emptyReason).toBe('sprint_empty');
    expect(view.totals.all).toBe(0);
    expect(view.columns.every((column) => column.count === 0 && column.tasks.length === 0)).toBe(
      true,
    );
  });

  it('does not call a sprint empty when a project filter leaves no tasks', () => {
    const view = toSprintView(
      board({ columns: MEMORY_TASK_STATUSES.map((status) => ({ status, tasks: [] })) }),
      { asOf: AS_OF, project: { id: 'project-2', title: 'Website', ref: '#2' } },
    );
    expectValid(view);
    expect(view.project).toEqual({ id: 'project-2', ref: '#2', title: 'Website' });
    expect(view.emptyReason).toBeNull();
    expect(view.totals.all).toBe(4);
  });

  it('returns an empty view with no_active_sprint when there is no board', () => {
    const view = toSprintView(null, { asOf: AS_OF });
    expectValid(view);
    expect(view.sprint).toBeNull();
    expect(view.emptyReason).toBe('no_active_sprint');
    expect(view.columns.map((column) => column.status)).toEqual([...MEMORY_TASK_STATUSES]);
    expect(view.columns.every((column) => column.count === 0 && column.tasks.length === 0)).toBe(
      true,
    );
    expect(view.totals).toEqual({
      all: 0,
      byStatus: { not_started: 0, in_progress: 0, waiting: 0, on_hold: 0, done: 0, archived: 0 },
    });
    expect(view.truncated).toBe(false);
  });

  it('returns not_found when the host says the sprint was not found', () => {
    const view = toSprintView(null, {
      asOf: AS_OF,
      missing: 'not_found',
      project: { id: 'project-1', title: 'Development' },
    });
    expectValid(view);
    expect(view.sprint).toBeNull();
    expect(view.emptyReason).toBe('not_found');
    expect(view.project).toEqual({ id: 'project-1', ref: null, title: 'Development' });
  });

  it('maps task fields and leaves out everything else', () => {
    const input = board({
      columns: [
        {
          status: 'in_progress',
          tasks: [
            {
              task: {
                id: 'task-1',
                title: 'Write the mapper',
                status: 'in_progress',
                ref: 'DEV-7',
                url: 'https://unisoul.example/my-anything/memory/task-1',
                fields: {
                  priority: 'high',
                  area: 'Engineering',
                  assignee: 'Cody',
                  due: '2026-12-24',
                  order: 2,
                },
                // Fields a real record carries that the view must not.
                ...{ body: 'private notes', workspaceId: 'w-1', assigneeUserId: 'user-1' },
              },
              project: { title: 'Development', ref: '#1', ...{ id: 'project-1', key: 'DEV' } },
            },
            task('2', 'in_progress', { ref: null, fields: { priority: 'someday', assignee: '' } }),
          ],
        },
      ],
    });
    const view = toSprintView(input, { asOf: AS_OF });
    expectValid(view);
    expect(view.columns[1]?.tasks).toEqual([
      {
        id: 'task-1',
        ref: 'DEV-7',
        title: 'Write the mapper',
        status: 'in_progress',
        priority: 'high',
        assignee: { name: 'Cody' },
        area: 'Engineering',
        project: { ref: '#1', title: 'Development' },
        url: 'https://unisoul.example/my-anything/memory/task-1',
      },
      {
        id: '2',
        ref: null,
        title: 'Task 2',
        status: 'in_progress',
        priority: null,
        assignee: null,
        area: null,
        project: { ref: '#1', title: 'Development' },
        url: null,
      },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/private notes|w-1|user-1|2026-12-24/);
  });

  it('reads the sprint label in any case, else from the status, and takes an override', () => {
    const labelled = (label: string | null | undefined, status: string) =>
      toSprintView(board({ sprint: { ...board().sprint, label, status } }), { asOf: AS_OF }).sprint
        ?.label;
    expect(labelled('Next', 'planned')).toBe('next');
    expect(labelled('future', 'planned')).toBe('future');
    expect(labelled('Done', 'completed')).toBe('done');
    expect(labelled(undefined, 'active')).toBe('current');
    expect(labelled(null, 'completed')).toBe('done');
    expect(labelled(undefined, 'planned')).toBe('future');
    expect(toSprintView(board(), { asOf: AS_OF, label: 'next' }).sprint?.label).toBe('next');
  });

  it('refuses an unknown sprint status and a bad asOf', () => {
    expect(() =>
      toSprintView(board({ sprint: { ...board().sprint, status: 'archived' } })),
    ).toThrow(/Unknown sprint status/);
    expect(() => toSprintView(board(), { asOf: 'yesterday' })).toThrow(/asOf/);
  });

  it('takes asOf as a Date and defaults to now', () => {
    expect(toSprintView(null, { asOf: new Date(AS_OF) }).asOf).toBe(AS_OF);
    const before = Date.now();
    const asOf = Date.parse(toSprintView(null).asOf);
    expect(asOf).toBeGreaterThanOrEqual(before);
    expect(asOf).toBeLessThanOrEqual(Date.now());
  });

  it('does not change its input', () => {
    const input = board();
    const copy = structuredClone(input);
    toSprintView(input, { asOf: AS_OF });
    expect(input).toEqual(copy);
  });
});

describe('toSprintView with @unisoul-ai/memory', () => {
  it('maps a MemoryBoard from the engine as it is', async () => {
    const memory = new InMemoryMemoryStore({
      defaultActor: { name: 'Test', client: 'test' },
      webBaseUrl: 'https://unisoul.example',
    });
    const { record: project } = await memory.commitChange({
      change: { kind: 'create', type: 'project', title: 'Development' },
    });
    const sprint = await memory.createSprint({ projectId: project.id, name: 'Sprint 1' });
    const ids: string[] = [];
    for (const [title, status] of [
      ['One', 'not_started'],
      ['Two', 'in_progress'],
      ['Three', 'done'],
    ] as const) {
      const { record } = await memory.commitChange({
        change: {
          kind: 'create',
          type: 'task',
          title,
          status,
          parentProjectId: project.id,
          fields: { priority: 'high', area: 'Engineering', assignee: 'Cody' },
        },
      });
      ids.push(record.id);
    }
    await memory.assignSprint({ sprintId: sprint.id, taskIds: ids });
    await memory.startSprint({ sprintId: sprint.id });

    const memoryBoard: MemoryBoard = await memory.getBoard({ sprintId: sprint.id });
    const view = toSprintView(memoryBoard, {
      asOf: AS_OF,
      limit: MEMORY_SPRINT_LIMITS.sprintTasksMax,
      project: { id: project.id, title: project.title, ref: project.ref },
    });
    await memory.close();

    expectValid(view);
    expect(view.sprint).toMatchObject({ name: 'Sprint 1', label: 'current', status: 'active' });
    expect(view.totals.all).toBe(3);
    expect(view.columns.map((column) => column.count)).toEqual([1, 1, 0, 0, 1, 0]);
    // Default columns carry exactly what they did before projects could define statuses.
    expect(Object.keys(view.columns[0]!)).toEqual(['status', 'label', 'count', 'tasks']);
    expect(view.limit).toBe(500);
    expect(view.columns[0]?.tasks[0]).toMatchObject({
      title: 'One',
      ref: 'DEV-2',
      priority: 'high',
      assignee: { name: 'Cody' },
      area: 'Engineering',
      project: { ref: '#1', title: 'Development' },
    });
    expect(view.columns[0]?.tasks[0]?.url).toMatch(/^https:\/\/unisoul\.example\//);
  });

  it('maps a project board with its own statuses', async () => {
    const memory = new InMemoryMemoryStore({ defaultActor: { name: 'Test', client: 'test' } });
    const { record: project } = await memory.commitChange({
      change: {
        kind: 'create',
        type: 'project',
        title: 'Prospects',
        fields: {
          statuses: [
            { key: 'not_contacted', label: 'Not contacted', category: 'todo' },
            { key: 'booked', label: 'Booked', category: 'done', tone: 'success' },
          ],
        },
      },
    });
    const sprint = await memory.createSprint({ projectId: project.id, name: 'Outreach' });
    await memory.commitChange({
      change: {
        kind: 'create',
        type: 'task',
        title: 'Acme',
        status: 'booked',
        parentProjectId: project.id,
        sprintId: sprint.id,
      },
    });
    const view = toSprintView(await memory.getBoard({ sprintId: sprint.id }), { asOf: AS_OF });
    await memory.close();
    expectValid(view);
    expect(view.columns.map(({ tasks, ...column }) => [column, tasks.length])).toEqual([
      [{ status: 'not_contacted', label: 'Not contacted', category: 'todo', count: 0 }, 0],
      [{ status: 'booked', label: 'Booked', category: 'done', tone: 'success', count: 1 }, 1],
      [{ status: 'archived', label: 'Archived', count: 0 }, 0],
    ]);
  });
});
