import { toSprintView, type SprintBoardInput, type SprintBoardTaskInput } from '../src/index.js';

export const AS_OF = '2026-12-21T04:00:00.000Z';
/** One minute after AS_OF: a fresh board. */
export const NOW = Date.parse('2026-12-21T04:01:00.000Z');

export function task(
  id: string,
  status: string,
  extra: Partial<SprintBoardTaskInput['task']> = {},
): SprintBoardTaskInput {
  return {
    task: { id, title: `Task ${id}`, status, ref: `DEV-${id}`, fields: {}, ...extra },
    project: { title: 'Development', ref: '#1' },
  };
}

export function board(overrides: Partial<SprintBoardInput> = {}): SprintBoardInput {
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
      {
        status: 'not_started',
        tasks: [
          task('1', 'not_started', {
            url: 'https://example.com/tasks/1',
            fields: { priority: 'high', area: 'Engineering', assignee: 'Cody' },
          }),
        ],
      },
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

export const fullView = () => toSprintView(board(), { asOf: AS_OF });
