import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  HANDOFF_TASK_STATUSES,
  defaultHandoffDbPath,
  defaultSecretsDir,
  openLocalHandoff,
  redactSecrets,
  taskView,
  type HandoffProvider,
  type HandoffService,
  type HandoffTarget,
  type HandoffTask,
  type HandoffTaskStatus,
} from '@unisoul-ai/handoff';
import { UsageError } from './usage.js';

/** The Agent name CLI dispatches are sent as, unless `--as` names another. */
export const CLI_HANDOFF_AGENT = 'unisoul-cli';

export interface HandoffCommandValues {
  agent?: string;
  as?: string;
  provider?: string;
  'fire-url'?: string;
  'token-file'?: string;
  'token-env'?: string;
  name?: string;
  title?: string;
  instructions?: string;
  summary?: string;
  status?: string;
  'pr-url'?: string;
  target?: string;
  limit?: string;
  home?: string;
  db?: string;
  json?: boolean;
}

export interface HandoffCommandIo {
  stdout: (text: string) => void;
  cwd: string;
  env: Record<string, string | undefined>;
}

const PROVIDERS: Record<string, HandoffProvider> = {
  'claude-routine': 'claude_code_routine',
  claude_code_routine: 'claude_code_routine',
  webhook: 'signed_webhook',
  signed_webhook: 'signed_webhook',
};

/** Paths the CLI uses: --db or $UNISOUL_HANDOFF_DB, and --home or $UNISOUL_HOME. */
export function handoffPaths(values: HandoffCommandValues, io: HandoffCommandIo) {
  const env = { ...io.env, ...(values.home ? { UNISOUL_HOME: resolve(io.cwd, values.home) } : {}) };
  const dbPath = values.db ? resolve(io.cwd, values.db) : defaultHandoffDbPath(env);
  return { env, dbPath, secretsDir: defaultSecretsDir(env) };
}

function required(value: string | undefined, flag: string, usage: string): string {
  if (!value?.trim()) throw new UsageError(`${flag} is required: ${usage}`);
  return value.trim();
}

/** Reads a token without putting it on the command line, where shell history would keep it. */
function readToken(values: HandoffCommandValues, io: HandoffCommandIo): string | undefined {
  if (values['token-file']) {
    return readFileSync(resolve(io.cwd, values['token-file']), 'utf8').trim() || undefined;
  }
  const name = values['token-env'] ?? 'UNISOUL_ROUTINE_TOKEN';
  return io.env[name]?.trim() || undefined;
}

function iso(value: Date | null): string {
  return value ? value.toISOString() : '-';
}

function targetLine(target: HandoffTarget): string {
  const label = target.name ? ` (${target.name})` : '';
  return `${target.id}  ${target.provider}  runner=${target.agentConnectionId}${label}  ${target.credentialStatus}\n`;
}

function taskLine(task: HandoffTask): string {
  return `${task.id}  ${task.status.padEnd(12)}  ${iso(task.createdAt)}  ${task.title ?? '(untitled)'}\n`;
}

function print(io: HandoffCommandIo, values: HandoffCommandValues, json: unknown, text: string) {
  io.stdout(values.json ? `${JSON.stringify(json, null, 2)}\n` : text);
}

function positiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new UsageError(`${flag} must be a positive whole number.`);
  }
  return number;
}

async function cmdTargets(
  service: HandoffService,
  [action, id]: string[],
  values: HandoffCommandValues,
  io: HandoffCommandIo,
): Promise<number> {
  switch (action) {
    case 'add': {
      const usage =
        'unisoul handoff targets add --agent <runner> --provider claude-routine|webhook --fire-url <url>';
      const agent = required(values.agent, '--agent', usage);
      const provider = PROVIDERS[required(values.provider, '--provider', usage)];
      if (!provider) throw new UsageError('--provider must be claude-routine or webhook.');
      const fireUrl = required(values['fire-url'], '--fire-url', usage);
      const token = provider === 'claude_code_routine' ? readToken(values, io) : undefined;
      if (provider === 'claude_code_routine' && !token) {
        throw new UsageError(
          'A Claude Code routine needs its token: set $UNISOUL_ROUTINE_TOKEN, or pass --token-file <path> or --token-env <VAR>.',
        );
      }
      const { target, secret } = await service.addTarget({
        agentConnectionId: agent,
        provider,
        fireUrl,
        name: values.name ?? null,
        ...(token ? { token } : {}),
      });
      print(
        io,
        values,
        { target: { ...target }, ...(secret ? { signing_secret: secret } : {}) },
        `Added target ${target.id} (${provider}, runner ${agent}).\n` +
          (secret
            ? `Signing secret (shown once; the runner verifies wake requests with it):\n  ${secret}\n`
            : 'The routine token is stored owner-only and is never shown again.\n') +
          `Grant an Agent: unisoul handoff grants add ${target.id} <agent>\n`,
      );
      return 0;
    }
    case 'list': {
      const targets = await service.store.listTargets();
      print(
        io,
        values,
        { targets },
        targets.length ? targets.map(targetLine).join('') : 'No targets.\n',
      );
      return 0;
    }
    case 'remove': {
      const targetId = required(id, '<target-id>', 'unisoul handoff targets remove <target-id>');
      const removed = await service.removeTarget(targetId);
      print(
        io,
        values,
        { removed },
        removed ? `Removed target ${targetId} and its token.\n` : 'No such target.\n',
      );
      return removed ? 0 : 1;
    }
    case 'token': {
      const targetId = required(id, '<target-id>', 'unisoul handoff targets token <target-id>');
      const token = readToken(values, io);
      if (!token) {
        throw new UsageError(
          'Set $UNISOUL_ROUTINE_TOKEN, or pass --token-file <path> or --token-env <VAR>.',
        );
      }
      const target = await service.setTargetToken(targetId, token);
      print(io, values, { target }, `Replaced the token of ${target.id}; it is active again.\n`);
      return 0;
    }
    default:
      throw new UsageError('handoff targets takes add, list, remove or token.');
  }
}

async function cmdGrants(
  service: HandoffService,
  [action, targetId, agent]: string[],
  values: HandoffCommandValues,
  io: HandoffCommandIo,
): Promise<number> {
  const usage = `unisoul handoff grants ${action ?? 'add'} <target-id>${action === 'list' ? '' : ' <agent>'}`;
  const target = required(targetId, '<target-id>', usage);
  switch (action) {
    case 'add': {
      const grant = await service.grant(target, required(agent, '<agent>', usage));
      print(
        io,
        values,
        { grant },
        `${grant.granteeAgentConnectionId} may now hand tasks to ${target}.\n`,
      );
      return 0;
    }
    case 'remove': {
      const removed = await service.revoke(target, required(agent, '<agent>', usage));
      print(io, values, { removed }, removed ? 'Grant removed.\n' : 'No such grant.\n');
      return removed ? 0 : 1;
    }
    case 'list': {
      const grants = await service.store.listGrants(target);
      print(
        io,
        values,
        { grants },
        grants.length
          ? grants.map((grant) => `${grant.granteeAgentConnectionId}\n`).join('')
          : 'No grants.\n',
      );
      return 0;
    }
    default:
      throw new UsageError('handoff grants takes add, remove or list.');
  }
}

async function cmdWebhook(
  service: HandoffService,
  [action, agent, url]: string[],
  values: HandoffCommandValues,
  io: HandoffCommandIo,
): Promise<number> {
  const usage = `unisoul handoff webhook ${action ?? 'set'} <agent>${action === 'set' ? ' <url>' : ''}`;
  const id = required(agent, '<agent>', usage);
  switch (action) {
    case 'set': {
      const { webhook, secret } = await service.setResultWebhook(id, required(url, '<url>', usage));
      print(
        io,
        values,
        { webhook, signing_secret: secret },
        `Results of tasks ${id} hands off now go to ${webhook.url}.\n` +
          `Signing secret (shown once; verify deliveries with @unisoul-ai/handoff-protocol):\n  ${secret}\n`,
      );
      return 0;
    }
    case 'remove': {
      const removed = await service.removeResultWebhook(id);
      print(
        io,
        values,
        { removed },
        removed ? 'Webhook removed.\n' : 'No webhook for that Agent.\n',
      );
      return removed ? 0 : 1;
    }
    case 'test': {
      const delivery = await service.store.enqueueTestDelivery(id);
      if (!delivery) {
        print(io, values, { queued: false }, 'No webhook for that Agent.\n');
        return 1;
      }
      const sent = await service.deliverResults();
      print(
        io,
        values,
        { delivery_id: delivery.id, ...sent },
        `Test event ${delivery.id}: ${JSON.stringify(sent)}\n`,
      );
      return 0;
    }
    default:
      throw new UsageError('handoff webhook takes set, remove or test.');
  }
}

/** Run the in-process jobs once, so CLI changes deliver their result webhooks straight away. */
async function settle(service: HandoffService): Promise<void> {
  await service.expireTasks();
  await service.deliverResults();
}

export async function cmdHandoff(
  positionals: string[],
  values: HandoffCommandValues,
  io: HandoffCommandIo,
  open: (paths: ReturnType<typeof handoffPaths>) => HandoffService = (paths) =>
    openLocalHandoff({ env: paths.env, dbPath: paths.dbPath, secretsDir: paths.secretsDir }),
): Promise<number> {
  const [group, ...rest] = positionals;
  const known = ['targets', 'grants', 'webhook', 'dispatch', 'show', 'list', 'report', 'tick'];
  if (!group || !known.includes(group)) {
    throw new UsageError(`handoff takes ${known.join(', ')}.`);
  }
  const service = open(handoffPaths(values, io));
  // Redacted from any error message, along with anything token-shaped.
  const secrets = [
    io.env.UNISOUL_ROUTINE_TOKEN,
    values['token-env'] ? io.env[values['token-env']] : undefined,
  ];
  try {
    switch (group) {
      case 'targets':
        return await cmdTargets(service, rest, values, io);
      case 'grants':
        return await cmdGrants(service, rest, values, io);
      case 'webhook':
        return await cmdWebhook(service, rest, values, io);
      case 'dispatch': {
        const usage =
          'unisoul handoff dispatch <target-id> --instructions <text> [--title <t>] [--as <agent>]';
        const targetId = required(rest[0], '<target-id>', usage);
        const result = await service.dispatch({
          callerAgentConnectionId: values.as ?? CLI_HANDOFF_AGENT,
          targetId,
          title: values.title,
          instructions: required(values.instructions, '--instructions', usage),
        });
        await settle(service);
        const text = result.taskId
          ? `Task ${result.taskId}: ${result.status}${result.fired ? ` (fired: ${result.outcome})` : ''}${result.reason ? ` (refused: ${result.reason})` : ''}\n`
          : `Refused: ${result.reason}.${result.reason === 'not_granted' ? ` Grant the sender first: unisoul handoff grants add ${targetId} ${values.as ?? CLI_HANDOFF_AGENT}` : ''}\n`;
        print(io, values, result, text);
        return result.fired || result.status === 'approved' ? 0 : 1;
      }
      case 'show': {
        const taskId = required(rest[0], '<task-id>', 'unisoul handoff show <task-id>');
        const task = await service.store.getTask(taskId);
        if (!task) {
          print(io, values, { task: null }, 'No such task.\n');
          return 1;
        }
        const view = { ...taskView(task), instructions: task.instructions };
        print(
          io,
          values,
          view,
          Object.entries(view)
            .map(
              ([key, value]) =>
                `${key}: ${typeof value === 'object' && value !== null ? JSON.stringify(value) : (value ?? '-')}\n`,
            )
            .join(''),
        );
        return 0;
      }
      case 'list': {
        if (
          values.status &&
          !(HANDOFF_TASK_STATUSES as readonly string[]).includes(values.status)
        ) {
          throw new UsageError(`--status must be one of: ${HANDOFF_TASK_STATUSES.join(', ')}.`);
        }
        const tasks = await service.store.listTasks({
          ...(values.status ? { status: values.status as HandoffTaskStatus } : {}),
          ...(values.target ? { dispatchTargetId: values.target } : {}),
          limit: positiveInt(values.limit, '--limit') ?? 50,
        });
        print(
          io,
          values,
          { tasks: tasks.map(taskView) },
          tasks.length ? tasks.map(taskLine).join('') : 'No tasks.\n',
        );
        return 0;
      }
      case 'report': {
        const usage =
          'unisoul handoff report <task-id> --status succeeded|failed --summary <text> [--pr-url <url>]';
        const taskId = required(rest[0], '<task-id>', usage);
        const task = await service.store.getTask(taskId);
        const target = task?.dispatchTargetId
          ? await service.store.getTarget(task.dispatchTargetId)
          : undefined;
        // The person at the keyboard reports on the runner's behalf.
        const reported = await service.reportResult({
          taskId,
          runnerAgentConnectionId: target?.agentConnectionId ?? '',
          status: required(values.status, '--status', usage),
          summary: required(values.summary, '--summary', usage),
          prUrl: values['pr-url'],
        });
        await settle(service);
        print(
          io,
          values,
          { task_id: reported.id, status: reported.status },
          `Task ${reported.id}: ${reported.status}\n`,
        );
        return 0;
      }
      default: {
        const expired = await service.expireTasks();
        const sent = await service.deliverResults();
        print(
          io,
          values,
          { expired: expired.length, ...sent },
          `Expired ${expired.length}; webhooks ${JSON.stringify(sent)}\n`,
        );
        return 0;
      }
    }
  } catch (error) {
    if (error instanceof Error) error.message = redactSecrets(error.message, secrets);
    throw error;
  } finally {
    await service.store.close();
  }
}
