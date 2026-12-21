import { MEMORY_SPRINT_LIMITS, isMemoryError, type MemoryBoard } from '@unisoul-ai/memory';
import type { Args } from './args.js';
import { TOOL_NAMES } from './tool-names.js';
import { ToolOutput } from './tool-output.js';
import type { LocalTool, ToolContext } from './tools.js';
import {
  SPRINT_BOARD_VIEW_URI,
  SPRINT_VIEW_STATUS_LABELS,
  toSprintView,
  type SprintView,
  type SprintViewEmptyReason,
} from './views.js';

/** Why a sprint lookup found nothing, or null when the error is about something else. */
function missingReason(
  error: unknown,
  wanted: { sprintId?: string; sprint?: string },
): 'no_active_sprint' | 'not_found' | null {
  if (!isMemoryError(error) || error.code !== 'not_found') return null;
  if (wanted.sprintId !== undefined) return 'not_found';
  const alias = (wanted.sprint ?? 'active').trim().toLowerCase();
  return alias === 'active' || alias === 'current' ? 'no_active_sprint' : 'not_found';
}

function emptyText(reason: SprintViewEmptyReason, wanted: { sprintId?: string; sprint?: string }) {
  if (reason === 'no_active_sprint') return 'There is no active sprint.';
  if (reason === 'sprint_empty') return 'This sprint has no tasks yet.';
  if (wanted.sprintId !== undefined) return 'No sprint with that id.';
  const sprint = (wanted.sprint ?? '').trim().toLowerCase();
  return sprint === 'next' ? 'There is no next sprint.' : `No sprint "${sprint}" was found.`;
}

const LABELS = { current: 'Current', next: 'Next', future: 'Future', done: 'Done' } as const;

/** The board in a few lines of text, for hosts that do not show the View. */
function summarize(view: SprintView, wanted: { sprintId?: string; sprint?: string }): string {
  const lines: string[] = [];
  const { sprint } = view;
  if (sprint) {
    const dates =
      sprint.startsOn || sprint.endsOn
        ? `, ${sprint.startsOn ?? 'no start date'} to ${sprint.endsOn ?? 'no end date'}`
        : '';
    lines.push(`Sprint: ${sprint.name} (${LABELS[sprint.label]}${dates})`);
    if (sprint.goal) lines.push(`Goal: ${sprint.goal}`);
  }
  if (view.project) {
    const ref = view.project.ref ? ` (${view.project.ref})` : '';
    lines.push(`Project: ${view.project.title}${ref}`);
  }
  if (view.emptyReason) {
    lines.push(emptyText(view.emptyReason, wanted));
    return lines.join('\n');
  }
  const counts = view.columns
    .map((column) => `${SPRINT_VIEW_STATUS_LABELS[column.status]} ${column.count}`)
    .join(', ');
  lines.push(`${view.totals.all} ${view.totals.all === 1 ? 'task' : 'tasks'}: ${counts}`);
  const listed = view.columns.reduce((sum, column) => sum + column.tasks.length, 0);
  if (view.truncated) {
    lines.push(
      `Truncated: the board lists ${listed} of the sprint's ${view.totals.all} tasks${
        view.limit === null ? '' : ` (limit ${view.limit})`
      }.`,
    );
  } else if (view.project && listed !== view.totals.all) {
    lines.push(
      `Counts cover the whole sprint; the board lists the ${listed} in ${view.project.title}.`,
    );
  }
  return lines.join('\n');
}

async function run(args: Args, context: ToolContext): Promise<ToolOutput> {
  const sprintId = args.optionalString('sprint_id');
  const sprint = args.optionalString('sprint');
  const projectId = args.optionalString('project_id');
  const wanted = {
    ...(sprintId !== undefined ? { sprintId } : {}),
    ...(sprint !== undefined ? { sprint } : {}),
  };
  const store = context.memory();
  // Read the project first, so a project that does not exist is an error and a
  // not_found from the board can only be about the sprint.
  const project = projectId === undefined ? null : (await store.getRecord(projectId)).record;

  let board: MemoryBoard | null = null;
  let missing: 'no_active_sprint' | 'not_found' | null = null;
  try {
    // The same read as the memory tool's board action.
    board = await store.getBoard({ ...wanted, ...(project ? { projectId: project.id } : {}) });
  } catch (error) {
    missing = missingReason(error, wanted);
    if (!missing) throw error;
  }

  const view = toSprintView(board, {
    ...(missing ? { missing } : {}),
    project: project ? { id: project.id, title: project.title, ref: project.ref ?? null } : null,
    limit: MEMORY_SPRINT_LIMITS.sprintTasksMax,
  });
  return new ToolOutput(summarize(view, wanted), { ...view });
}

export const sprintViewTool: LocalTool = {
  key: 'sprintView',
  definition: {
    name: TOOL_NAMES.sprintView,
    description: `Show a sprint as a board: its tasks in six columns by status (Not started, In progress, Waiting, On hold, Done, Archived). Read-only. Hosts that support MCP Apps show the board; every host gets a text summary with the sprint and the count in each column, and the board itself as structuredContent (SprintView v1). With no arguments it shows the active sprint. It reads the same board as ${TOOL_NAMES.memory} action=board; use that for the full task records, and ${TOOL_NAMES.memoryWrite} to change anything.`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sprint: {
          type: 'string',
          description:
            'Which sprint: active (the default), next, or a sprint slug. With project_id, that project is looked in first, then workspace sprints.',
        },
        sprint_id: {
          type: 'string',
          description: 'A sprint by id. Pass this or sprint, not both.',
        },
        project_id: {
          type: 'string',
          description:
            'A project id or ref. The board then lists only that project\u2019s tasks; counts still cover the whole sprint.',
        },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false, title: 'Show a sprint board' },
    // The nested key is the current one. Hosts are told to read the flat key
    // too, which older hosts only know, so both are set.
    _meta: {
      ui: { resourceUri: SPRINT_BOARD_VIEW_URI },
      'ui/resourceUri': SPRINT_BOARD_VIEW_URI,
    },
  },
  run,
};
