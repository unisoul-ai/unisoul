/**
 * The handoff Agent tools, independent of any transport: `dispatch_task` and
 * `get_dispatch_task` for the Agent handing work off, `read_task` and
 * `report_result` for the runner. A server lists `handoffToolDefinitions()`
 * and answers calls with `callHandoffTool()`.
 */
import type { DispatchCallResult, HandoffService } from './service.js';
import { HANDOFF_LIMITS, HandoffError, isHandoffError, type HandoffTask } from './types.js';

export const DISPATCH_TASK_TOOL = 'dispatch_task';
export const GET_DISPATCH_TASK_TOOL = 'get_dispatch_task';
export const READ_TASK_TOOL = 'read_task';
export const REPORT_RESULT_TOOL = 'report_result';

export type HandoffToolName =
  | typeof DISPATCH_TASK_TOOL
  | typeof GET_DISPATCH_TASK_TOOL
  | typeof READ_TASK_TOOL
  | typeof REPORT_RESULT_TOOL;

export interface HandoffToolDefinition {
  name: string;
  base: HandoffToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

const taskIdProperty = { type: 'string', description: 'Handoff task id (uuid).' };

/** The four tool definitions in MCP shape, with an optional name prefix. */
export function handoffToolDefinitions(options: { prefix?: string } = {}): HandoffToolDefinition[] {
  const p = options.prefix ?? '';
  return [
    {
      name: `${p}${DISPATCH_TASK_TOOL}`,
      base: DISPATCH_TASK_TOOL,
      description: `Hand one task to another Agent (for example a Claude Code routine). Pass target (the name, slug or id of a handoff target this Agent is granted) or target_id, a title and the instructions. If target matches several, the refusal lists choices: pass one's target_id. The grant is the approval: the task is created and the other Agent is woken in this call. The wake never carries the instructions; the other Agent reads them with ${p}${READ_TASK_TOOL}. Never retried: a fire_unknown task may already be running. To retry a task refused before waking, pass its task_id. Check progress with ${p}${GET_DISPATCH_TASK_TOOL}.`,
      inputSchema: {
        type: 'object',
        properties: {
          target: { type: 'string', description: 'Target name, slug, or id.' },
          target_id: { type: 'string', description: 'Handoff target id (uuid).' },
          title: { type: 'string', maxLength: HANDOFF_LIMITS.titleMax },
          instructions: {
            type: 'string',
            maxLength: HANDOFF_LIMITS.instructionsMax,
            description: 'What the other Agent should do.',
          },
          task_id: {
            ...taskIdProperty,
            description: 'Retry an approved task that was refused before waking.',
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: 'Hand a task to another Agent',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    {
      name: `${p}${GET_DISPATCH_TASK_TOOL}`,
      base: GET_DISPATCH_TASK_TOOL,
      description:
        'Check a task this Agent handed off: status, session link, deadline and the other Agent’s result. Read-only.',
      inputSchema: {
        type: 'object',
        properties: { task_id: taskIdProperty },
        required: ['task_id'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Check a handed-off task',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: `${p}${READ_TASK_TOOL}`,
      base: READ_TASK_TOOL,
      description:
        'Read the task you were woken to do. Pass the task id from your input. Returns the title, instructions and deadline.',
      inputSchema: {
        type: 'object',
        properties: { task_id: taskIdProperty },
        required: ['task_id'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Read my task',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: `${p}${REPORT_RESULT_TOOL}`,
      base: REPORT_RESULT_TOOL,
      description:
        'Report the result of the task you were woken to do: succeeded or failed, a short summary, and the pull request URL if you opened one. Call once, when you are done.',
      inputSchema: {
        type: 'object',
        properties: {
          task_id: taskIdProperty,
          status: { type: 'string', enum: ['succeeded', 'failed'] },
          summary: { type: 'string', maxLength: HANDOFF_LIMITS.summaryMax },
          pr_url: { type: 'string', description: 'https:// URL of the pull request.' },
        },
        required: ['task_id', 'status', 'summary'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Report my task result',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
  ];
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function dispatchResultView(result: DispatchCallResult): Record<string, unknown> {
  return {
    task_id: result.taskId,
    status: result.status,
    fired: result.fired,
    ...(result.outcome ? { outcome: result.outcome } : {}),
    ...(result.reason ? { reason: result.reason } : {}),
    ...(result.retryAfterMs !== undefined ? { retry_after_ms: result.retryAfterMs } : {}),
    ...(result.choices ? { choices: result.choices } : {}),
    ...(result.providerSessionUrl ? { provider_session_url: result.providerSessionUrl } : {}),
  };
}

/** What the sending Agent sees. Never the instructions' runner-only fields or any secret. */
export function taskView(task: HandoffTask): Record<string, unknown> {
  return {
    task_id: task.id,
    target_id: task.dispatchTargetId,
    status: task.status,
    title: task.title,
    created_at: iso(task.createdAt),
    claimed_at: iso(task.claimedAt),
    fired_at: iso(task.firedAt),
    provider_session_url: task.providerSessionUrl,
    deadline_at: iso(task.deadlineAt),
    reported_at: iso(task.reportedAt),
    result: task.result ?? null,
    result_pr_url: task.resultPrUrl,
    failure_reason: task.failureReason,
  };
}

/** What the runner sees. */
export function runnerTaskView(task: HandoffTask): Record<string, unknown> {
  return {
    task_id: task.id,
    title: task.title,
    instructions: task.instructions,
    status: task.status,
    deadline_at: iso(task.deadlineAt),
  };
}

export interface HandoffToolErrorBody {
  code: string;
  message: string;
  details: Record<string, unknown>;
}

export type HandoffToolResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; error: HandoffToolErrorBody };

function stringArg(
  args: Record<string, unknown>,
  key: string,
  required: boolean,
): string | undefined {
  const value = args[key];
  if (value === undefined || value === null || value === '') {
    if (required) throw new HandoffError('invalid_params', `${key} is required.`, { field: key });
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new HandoffError('invalid_params', `${key} must be a string.`, { field: key });
  }
  return value;
}

/**
 * Answers one tool call as `agent` (the calling Agent's name). Errors the
 * Agent can act on come back as `{ ok: false, error }`; anything else throws.
 */
export async function callHandoffTool(
  service: HandoffService,
  tool: HandoffToolName,
  args: Record<string, unknown>,
  context: { agent: string },
): Promise<HandoffToolResult> {
  try {
    switch (tool) {
      case DISPATCH_TASK_TOOL: {
        const targetId = stringArg(args, 'target_id', false);
        const target = stringArg(args, 'target', false);
        if (!targetId && !target) {
          throw new HandoffError('invalid_params', 'target_id or target is required.', {
            field: 'target_id',
          });
        }
        const result = await service.dispatch({
          callerAgentConnectionId: context.agent,
          ...(targetId ? { targetId } : { target }),
          title: args.title,
          instructions: args.instructions,
          taskId: stringArg(args, 'task_id', false) ?? null,
        });
        return { ok: true, payload: dispatchResultView(result) };
      }
      case GET_DISPATCH_TASK_TOOL: {
        const task = await service.getTaskForCaller(
          stringArg(args, 'task_id', true)!,
          context.agent,
        );
        return { ok: true, payload: taskView(task) };
      }
      case READ_TASK_TOOL: {
        const task = await service.readTask(stringArg(args, 'task_id', true)!, context.agent);
        return { ok: true, payload: runnerTaskView(task) };
      }
      case REPORT_RESULT_TOOL: {
        const task = await service.reportResult({
          taskId: stringArg(args, 'task_id', true)!,
          runnerAgentConnectionId: context.agent,
          status: args.status,
          summary: args.summary,
          prUrl: args.pr_url,
        });
        return { ok: true, payload: { task_id: task.id, status: task.status } };
      }
    }
  } catch (error) {
    if (isHandoffError(error)) {
      return {
        ok: false,
        error: { code: error.code, message: error.message, details: error.details },
      };
    }
    throw error;
  }
}
