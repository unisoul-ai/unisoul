/**
 * Example `SprintView` v1 boards, one for each thing a board can show, for
 * tests, docs and component previews. The data is made up. Every read gives
 * the same values: `asOf` is always `SPRINT_VIEW_V1_FIXTURE_AS_OF`.
 */
import type { SprintView } from './contract.js';
import { toSprintView, type SprintBoardInput, type SprintBoardTaskInput } from './mapper.js';

/** When every fixture was read. Pass it as `now` to show a fresh board. */
export const SPRINT_VIEW_V1_FIXTURE_AS_OF = '2026-01-14T09:30:00.000Z';

const asOf = SPRINT_VIEW_V1_FIXTURE_AS_OF;
const LIMIT = 500;

function task(
  number: number,
  status: string,
  title: string,
  fields: SprintBoardTaskInput['task']['fields'] = {},
): SprintBoardTaskInput {
  return {
    task: {
      id: `task-${number}`,
      ref: `DEMO-${number}`,
      title,
      status,
      fields,
      url: `https://example.com/tasks/${number}`,
    },
    project: { title: 'Demo project', ref: '#1' },
  };
}

const board: SprintBoardInput = {
  sprint: {
    id: 'sprint-demo',
    name: 'Example sprint',
    status: 'active',
    label: 'Current',
    startsOn: '2026-01-12',
    endsOn: '2026-01-23',
    goal: 'Show every part of the board',
    counts: {
      total: 8,
      byStatus: { not_started: 2, in_progress: 2, waiting: 1, on_hold: 1, done: 1, archived: 1 },
    },
  },
  columns: [
    {
      status: 'not_started',
      tasks: [
        task(1, 'not_started', 'Write the release notes', { priority: 'low', area: 'Docs' }),
        task(2, 'not_started', 'Check the board with a keyboard', { priority: 'medium' }),
      ],
    },
    {
      status: 'in_progress',
      tasks: [
        task(3, 'in_progress', 'Fix the sign-in error', {
          priority: 'urgent',
          area: 'Engineering',
          assignee: 'Sam',
        }),
        task(4, 'in_progress', 'Add a table view', {
          priority: 'high',
          area: 'Design',
          assignee: 'Alex',
        }),
      ],
    },
    { status: 'waiting', tasks: [task(5, 'waiting', 'Get feedback on the draft')] },
    { status: 'on_hold', tasks: [task(6, 'on_hold', 'Move to the new font')] },
    { status: 'done', tasks: [task(7, 'done', 'Agree the colours', { assignee: 'Alex' })] },
    { status: 'archived', tasks: [task(8, 'archived', 'Old idea')] },
  ],
  tasksTruncated: false,
};

export const SPRINT_VIEW_V1_FIXTURES = {
  /** A current sprint with tasks in all six default columns. */
  full: toSprintView(board, { asOf, limit: LIMIT }),
  /** A board filtered to one project, with more tasks in the sprint than it lists. */
  truncated: toSprintView(
    {
      ...board,
      sprint: {
        ...board.sprint,
        counts: { total: 640, byStatus: { not_started: 400, in_progress: 200, done: 40 } },
      },
      tasksTruncated: true,
    },
    { asOf, limit: LIMIT, project: { id: 'project-demo', title: 'Demo project', ref: '#1' } },
  ),
  /** A sprint with no tasks. */
  sprintEmpty: toSprintView(
    { ...board, sprint: { ...board.sprint, counts: { total: 0, byStatus: {} } }, columns: [] },
    { asOf, limit: LIMIT },
  ),
  /** No sprint is active. */
  noActiveSprint: toSprintView(null, { asOf, missing: 'no_active_sprint' }),
  /** The sprint asked for does not exist. */
  notFound: toSprintView(null, { asOf, missing: 'not_found' }),
} as const satisfies Readonly<Record<string, SprintView>>;
