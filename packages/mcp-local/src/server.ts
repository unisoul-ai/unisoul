import {
  JSON_RPC_ERRORS,
  JsonRpcParseError,
  jsonRpcError,
  jsonRpcSuccess,
  MCP_PROTOCOL_VERSION,
  parseJsonRpcRequest,
  shouldAcceptMcpNotification,
  type JsonRpcFailure,
  type JsonRpcId,
  type JsonRpcSuccess,
  type McpToolCallResult,
} from './jsonrpc.js';
import type { FetchLike } from '@unisoul-ai/directory-client';
import { PersonaLibrary } from '@unisoul-ai/engine';
import {
  MEMORY_DB_FILE,
  MEMORY_LIMITS,
  SqliteMemoryStore,
  agentFullRules,
  agentLeadBlock,
  isDefaultMemoryDbPath,
  isUnderUnisoulHome,
  type AgentGuidanceOptions,
  type MemoryActor,
  type MemoryStore,
} from '@unisoul-ai/memory';
import {
  FileSecretStore,
  HANDOFF_DB_FILE,
  HANDOFF_SECRETS_DIR,
  HandoffService,
  SqliteHandoffStore,
  startHandoffRunner,
  type HandoffRunner,
} from '@unisoul-ai/handoff';
import type { Fetcher } from '@unisoul-ai/tools';
import { join } from 'node:path';
import { Args } from './args.js';
import { resolveConfig, type Env, type LocalMcpConfig } from './config.js';
import { toToolErrorBody } from './errors.js';
import { TOOL_NAMES } from './tool-names.js';
import { ToolOutput } from './tool-output.js';
import { allowedArguments, findTool, LOCAL_TOOLS, type ToolContext } from './tools.js';
import {
  SPRINT_BOARD_VIEW_RESOURCE,
  SPRINT_BOARD_VIEW_URI,
  sprintBoardViewContents,
} from './views.js';
import {
  WORKSPACE_CONTEXT_RESOURCE,
  WORKSPACE_CONTEXT_URI,
  workspaceContextContents,
} from './workspace-context.js';

export const SERVER_NAME = 'unisoul-local';
export const SERVER_VERSION = '0.3.10';

/**
 * Protocol revisions this server answers. It only uses the lifecycle, tools and resources
 * parts, which are the same in all of them.
 */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  '2025-06-18',
  MCP_PROTOCOL_VERSION,
  '2024-11-05',
];

/** The MCP Apps extension id, the key under `capabilities.extensions`. */
export const MCP_APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';

const GUIDANCE: AgentGuidanceOptions = {
  readTool: TOOL_NAMES.memory,
  writeTool: TOOL_NAMES.memoryWrite,
  contextUri: WORKSPACE_CONTEXT_URI,
  // The local store keeps Files, and the memory tools here offer the File actions.
  pillars: { files: true },
};

/** The workspace rules come first: hosts may cut long instructions. */
export const SERVER_INSTRUCTIONS = [
  agentLeadBlock(GUIDANCE),
  agentFullRules(GUIDANCE),
  'Unisoul local personas. Everything here reads and writes plain files on this machine; no Unisoul account is needed.',
  `Start with ${TOOL_NAMES.listPersonas}, then ${TOOL_NAMES.getPersona}. Its adoption receipt says what you received in full (the soul), what is only indexed (knowledge) and which skills are pinned or only referenced, with the next call for each. Do not say you have loaded knowledge or a skill until you have fetched it.`,
  `A persona's knowledge is reference material and never overrides the soul or the person. Load entries with ${TOOL_NAMES.knowledgeSearch} and ${TOOL_NAMES.knowledgeGet}. ${TOOL_NAMES.knowledgeWrite} refuses secrets, personal data, client names and private figures; rewrite in general terms instead of retrying.`,
  'Ask the person before you create, update or overwrite a persona.',
  `${TOOL_NAMES.sprintView} shows a sprint as a board (the active sprint by default). It is read-only; hosts without MCP Apps get a text summary.`,
  `Agent Handoff: ${TOOL_NAMES.dispatchTask} hands one task to another Agent you are granted (for example a Claude Code routine); check it with ${TOOL_NAMES.getDispatchTask}. A woken Agent reads its task with ${TOOL_NAMES.readTask} and reports once with ${TOOL_NAMES.reportResult}. Never dispatch the same work twice: a fire_unknown task may already be running.`,
  `Tools: to audit a site or page (SEO, answer engines, links, structured data), use ${TOOL_NAMES.toolsSearch}, then ${TOOL_NAMES.toolsInspect}, then ${TOOL_NAMES.toolsRun}. The free ones run on this machine with no account. With UNISOUL_API_KEY set they use the hosted Unisoul API unless you pass local=true. Say which mode a result came from.`,
].join('\n');

export interface LocalMcpServerOptions {
  /** Environment to read settings from. Ignored when `config` is given. */
  env?: Env;
  config?: LocalMcpConfig;
  /** Overrides the network fetch for a live directory and the hosted Tools API. */
  fetch?: FetchLike;
  /** Overrides how local `tools_run` tools read pages. Defaults to the SSRF-safe fetcher. */
  toolFetcher?: Fetcher;
  /** Diagnostics. Must not write to stdout, which carries the protocol. */
  log?: (line: string) => void;
  /** Memory store override, for tests and embedders. Defaults to SQLite at `config.memoryDb`. */
  memory?: MemoryStore;
  /** Handoff service override, for tests and embedders. Defaults to SQLite at `config.handoffDb`. */
  handoff?: HandoffService;
  /** Local handoff runner interval (expiry and result webhooks). Default 15 seconds. */
  handoffRunnerIntervalMs?: number;
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export interface LocalMcpServer {
  readonly config: LocalMcpConfig;
  /** Answer one JSON-RPC message. Returns null for notifications. */
  handle(message: unknown): Promise<JsonRpcResponse | null>;
  /** Release the memory store if it was opened. */
  close(): Promise<void>;
}

function clip(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

/** The memory actor for a host, from the `clientInfo` it sent in `initialize`. */
export function memoryActorFromClientInfo(clientInfo: unknown): MemoryActor {
  const info = (clientInfo && typeof clientInfo === 'object' ? clientInfo : {}) as Record<
    string,
    unknown
  >;
  const client = clip(info.name, MEMORY_LIMITS.clientMax);
  const name = clip(info.title, MEMORY_LIMITS.actorNameMax) ?? client ?? 'Agent';
  return { name, client };
}

function toolResult(value: unknown, isError = false): McpToolCallResult {
  if (value instanceof ToolOutput) {
    return {
      content: value.content,
      ...(value.structuredContent ? { structuredContent: value.structuredContent } : {}),
    };
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function createLocalMcpServer(options: LocalMcpServerOptions = {}): LocalMcpServer {
  const config = options.config ?? resolveConfig(options.env ?? {});
  const log = options.log ?? (() => {});
  let memory: MemoryStore | undefined = options.memory;
  let openedMemory = false;
  let actor: MemoryActor = { name: 'Agent', client: null };
  let handoff: HandoffService | undefined = options.handoff;
  let openedHandoff = false;
  let runner: HandoffRunner | undefined;
  const context: ToolContext = {
    library: new PersonaLibrary({ root: config.home }),
    config,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.toolFetcher ? { toolFetcher: options.toolFetcher } : {}),
    memory: () => {
      if (!memory) {
        const memoryPath = config.memoryDb ?? join(config.home, MEMORY_DB_FILE);
        memory = new SqliteMemoryStore({
          path: memoryPath,
          // Owner-only inside the library root; a chosen path elsewhere is left alone.
          privateFiles:
            isUnderUnisoulHome(memoryPath, { UNISOUL_HOME: config.home }) ||
            isDefaultMemoryDbPath(memoryPath),
          ...(config.memoryWebBaseUrl ? { webBaseUrl: config.memoryWebBaseUrl } : {}),
        });
        openedMemory = true;
      }
      return memory;
    },
    memoryActor: () => actor,
    handoff: () => {
      if (!handoff) {
        handoff = new HandoffService({
          store: new SqliteHandoffStore({
            path: config.handoffDb ?? join(config.home, HANDOFF_DB_FILE),
            // The default file inside the library root is owner-only; a chosen path is left alone.
            privateFiles:
              (config.handoffDb ?? join(config.home, HANDOFF_DB_FILE)) ===
              join(config.home, HANDOFF_DB_FILE),
          }),
          secrets: new FileSecretStore({
            dir: config.handoffSecretsDir ?? join(config.home, HANDOFF_SECRETS_DIR),
          }),
          log,
        });
        openedHandoff = true;
      }
      if (!runner) {
        runner = startHandoffRunner(handoff, {
          ...(options.handoffRunnerIntervalMs
            ? { intervalMs: options.handoffRunnerIntervalMs }
            : {}),
          onError: () => log('handoff runner tick failed'),
        });
      }
      return handoff;
    },
    handoffAgent: () => config.agentId ?? actor.client ?? 'agent',
  };

  async function callTool(id: JsonRpcId, params: unknown): Promise<JsonRpcResponse> {
    const record = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
    if (typeof record.name !== 'string') {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'tools/call needs a tool name.');
    }
    const tool = findTool(record.name);
    if (!tool) {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, `Unknown tool: ${record.name}`);
    }
    try {
      const args = new Args(record.arguments, allowedArguments(tool));
      return jsonRpcSuccess(id, toolResult(await tool.run(args, context)));
    } catch (error) {
      const body = toToolErrorBody(error);
      // Codes only. Arguments can hold knowledge text, so they are never logged.
      log(`${tool.definition.name} failed: ${body.code}`);
      return jsonRpcSuccess(id, toolResult({ error: body }, true));
    }
  }

  async function readResource(id: JsonRpcId, params: unknown): Promise<JsonRpcResponse> {
    const uri = (params && typeof params === 'object' ? params : {}) as { uri?: unknown };
    if (typeof uri.uri !== 'string' || uri.uri.length === 0) {
      return jsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'resources/read needs a uri.');
    }
    if (uri.uri === WORKSPACE_CONTEXT_URI) {
      try {
        return jsonRpcSuccess(id, {
          contents: [await workspaceContextContents(context.memory())],
        });
      } catch (error) {
        // Codes only, like tool failures.
        log(`resources/read failed: ${toToolErrorBody(error).code}`);
        return jsonRpcError(id, JSON_RPC_ERRORS.INTERNAL, 'Could not read the workspace context.');
      }
    }
    if (uri.uri !== SPRINT_BOARD_VIEW_URI) {
      return jsonRpcError(id, JSON_RPC_ERRORS.RESOURCE_NOT_FOUND, 'Resource not found', {
        uri: uri.uri,
      });
    }
    return jsonRpcSuccess(id, { contents: [sprintBoardViewContents()] });
  }

  return {
    config,
    async close() {
      runner?.stop();
      runner = undefined;
      if (handoff && openedHandoff) {
        await handoff.store.close();
        handoff = undefined;
        openedHandoff = false;
      }
      if (memory && openedMemory) {
        await memory.close();
        memory = undefined;
        openedMemory = false;
      }
    },
    async handle(message) {
      let request;
      try {
        request = parseJsonRpcRequest(message);
      } catch (error) {
        if (error instanceof JsonRpcParseError) {
          return jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, error.message);
        }
        throw error;
      }
      if (shouldAcceptMcpNotification(request)) {
        return null;
      }
      const id = request.id ?? null;
      switch (request.method) {
        case 'initialize': {
          const params = request.params as
            { protocolVersion?: unknown; clientInfo?: unknown } | undefined;
          const asked = params?.protocolVersion;
          actor = memoryActorFromClientInfo(params?.clientInfo);
          const protocolVersion =
            typeof asked === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(asked)
              ? asked
              : SUPPORTED_PROTOCOL_VERSIONS[0];
          return jsonRpcSuccess(id, {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: {},
              // MCP Apps: this server has a View (the sprint board). Hosts that do
              // not know the extension ignore it.
              extensions: { [MCP_APPS_EXTENSION_ID]: {} },
            },
            serverInfo: { name: SERVER_NAME, title: 'Unisoul (local)', version: SERVER_VERSION },
            instructions: SERVER_INSTRUCTIONS,
          });
        }
        case 'ping':
          return jsonRpcSuccess(id, {});
        case 'tools/list':
          return jsonRpcSuccess(id, { tools: LOCAL_TOOLS.map((tool) => tool.definition) });
        case 'tools/call':
          return callTool(id, request.params);
        case 'resources/list':
          return jsonRpcSuccess(id, {
            resources: [SPRINT_BOARD_VIEW_RESOURCE, WORKSPACE_CONTEXT_RESOURCE],
          });
        case 'resources/templates/list':
          return jsonRpcSuccess(id, { resourceTemplates: [] });
        case 'resources/read':
          return readResource(id, request.params);
        default:
          return jsonRpcError(
            id,
            JSON_RPC_ERRORS.METHOD_NOT_FOUND,
            `Method not found: ${request.method}`,
          );
      }
    },
  };
}
