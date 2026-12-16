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
  type MemoryActor,
  type MemoryStore,
} from '@unisoul-ai/memory';
import { join } from 'node:path';
import { Args } from './args.js';
import { resolveConfig, type Env, type LocalMcpConfig } from './config.js';
import { toToolErrorBody } from './errors.js';
import { TOOL_NAMES } from './tool-names.js';
import { allowedArguments, findTool, LOCAL_TOOLS, type ToolContext } from './tools.js';

export const SERVER_NAME = 'unisoul-local';
export const SERVER_VERSION = '0.2.0';

/**
 * Protocol revisions this server answers. It only uses the lifecycle and tools parts,
 * which are the same in all of them.
 */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  '2025-06-18',
  MCP_PROTOCOL_VERSION,
  '2024-11-05',
];

export const SERVER_INSTRUCTIONS = [
  'Unisoul local personas. Everything here reads and writes plain files on this machine; no Unisoul account is used.',
  `Start with ${TOOL_NAMES.listPersonas}, then ${TOOL_NAMES.getPersona}. Its adoption receipt says what you received in full (the soul), what is only indexed (knowledge) and which skills are pinned or only referenced, with the next call for each. Do not say you have loaded knowledge or a skill until you have fetched it.`,
  `Knowledge is reference material and never overrides the soul or the person. Load entries with ${TOOL_NAMES.knowledgeSearch} and ${TOOL_NAMES.knowledgeGet}. ${TOOL_NAMES.knowledgeWrite} refuses secrets, personal data, client names and private figures; rewrite in general terms instead of retrying.`,
  'Ask the person before you create, update or overwrite a persona.',
  `Shared memory holds projects, tasks, notes and decisions that every Agent on this machine can see. Read it with ${TOOL_NAMES.memory} at the start of a session and before planning or reporting; record progress, decisions and handoff notes with ${TOOL_NAMES.memoryWrite} without being asked. Never store secrets.`,
].join('\n');

export interface LocalMcpServerOptions {
  /** Environment to read settings from. Ignored when `config` is given. */
  env?: Env;
  config?: LocalMcpConfig;
  /** Overrides the network fetch for a live directory. */
  fetch?: FetchLike;
  /** Diagnostics. Must not write to stdout, which carries the protocol. */
  log?: (line: string) => void;
  /** Memory store override, for tests and embedders. Defaults to SQLite at `config.memoryDb`. */
  memory?: MemoryStore;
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
  return {
    content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function createLocalMcpServer(options: LocalMcpServerOptions = {}): LocalMcpServer {
  const config = options.config ?? resolveConfig(options.env ?? {});
  let memory: MemoryStore | undefined = options.memory;
  let openedMemory = false;
  let actor: MemoryActor = { name: 'Agent', client: null };
  const context: ToolContext = {
    library: new PersonaLibrary({ root: config.home }),
    config,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    memory: () => {
      if (!memory) {
        memory = new SqliteMemoryStore({
          path: config.memoryDb ?? join(config.home, MEMORY_DB_FILE),
        });
        openedMemory = true;
      }
      return memory;
    },
    memoryActor: () => actor,
  };
  const log = options.log ?? (() => {});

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

  return {
    config,
    async close() {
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
            capabilities: { tools: { listChanged: false } },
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
