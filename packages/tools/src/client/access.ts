import { ToolNotFoundError } from '../errors.js';
import type { Fetcher } from '../fetcher.js';
import { inspectTool, localToolRegistry, searchTools, type ToolRegistry } from '../registry.js';
import { runToolLocal } from '../run.js';
import { createToolsClient, type FetchLike, type RequestOptions } from './client.js';
import { DEFAULT_TOOLS_API_URL } from './default-url.js';
import { ToolsKeyRequiredError } from './errors.js';
import type {
  ToolsInspectResponse,
  ToolsRunRequest,
  ToolsRunResponse,
  ToolsSearchRequest,
  ToolsSearchResponse,
} from './types.js';

/** `local`: the bundled catalog and runner on this machine. `hosted`: the Unisoul API. */
export type ToolsMode = 'local' | 'hosted';

export interface ToolsSettings {
  apiKey?: string;
  baseUrl: string;
}

/** Reads `UNISOUL_API_KEY` and `UNISOUL_API_URL`. Blank values count as unset. */
export function resolveToolsSettings(env: Record<string, string | undefined>): ToolsSettings {
  const apiKey = env.UNISOUL_API_KEY?.trim();
  return {
    ...(apiKey ? { apiKey } : {}),
    baseUrl: env.UNISOUL_API_URL?.trim() || DEFAULT_TOOLS_API_URL,
  };
}

export interface ToolsAccessOptions extends Partial<ToolsSettings> {
  /** Stay on this machine even when there is an API key. */
  local?: boolean;
  /** For the hosted API. */
  fetch?: FetchLike;
  userAgent?: string;
  /** For pages that local tools read. Defaults to `createNodeFetcher()`. */
  fetcher?: Fetcher;
  /** The local catalog. */
  registry?: ToolRegistry;
}

/** Search, inspect and run in one mode. Every answer says which. */
export interface ToolsAccess {
  readonly mode: ToolsMode;
  search(
    request?: ToolsSearchRequest,
    options?: RequestOptions,
  ): Promise<{ mode: ToolsMode } & ToolsSearchResponse>;
  inspect(
    toolId: string,
    options?: RequestOptions,
  ): Promise<{ mode: ToolsMode } & ToolsInspectResponse>;
  run(
    request: ToolsRunRequest,
    options?: RequestOptions,
  ): Promise<{ mode: ToolsMode } & ToolsRunResponse>;
}

/** Hosted when there is an API key and `local` is not set, otherwise local. */
export function createToolsAccess(options: ToolsAccessOptions = {}): ToolsAccess {
  const { apiKey, baseUrl, fetch, userAgent, fetcher } = options;
  if (apiKey && !options.local) {
    const mode = 'hosted';
    const client = createToolsClient({
      apiKey,
      ...(baseUrl ? { baseUrl } : {}),
      ...(fetch ? { fetch } : {}),
      ...(userAgent ? { userAgent } : {}),
    });
    return {
      mode,
      search: async (request, o) => ({ ...(await client.search(request, o)), mode }),
      inspect: async (toolId, o) => ({ ...(await client.inspect({ tool_id: toolId }, o)), mode }),
      run: async (request, o) => ({ ...(await client.run(request, o)), mode }),
    };
  }

  const mode = 'local';
  const registry = options.registry ?? localToolRegistry;
  const howToGoHosted = apiKey
    ? 'Run it in hosted mode, without the local option.'
    : 'Set UNISOUL_API_KEY to use hosted tools.';
  return {
    mode,
    search: async ({ query, ...filters } = {}) => ({
      mode,
      results: searchTools(query, { ...filters, local: true, registry }),
    }),
    inspect: async (toolId) => {
      const tool = registry.get(toolId);
      if (!tool) throw new ToolNotFoundError(toolId, `in the local catalog. ${howToGoHosted}`);
      return { mode, ...inspectTool(toolId, { registry }) };
    },
    run: async ({ tool_id: id, input }, o) => {
      // The local catalog cannot tell a hosted tool from a typing mistake, so say both.
      const tool = registry.get(id);
      if (!tool?.local) {
        throw new ToolsKeyRequiredError(
          `"${id}" is not a free local tool. ${
            tool ? 'It is a hosted tool, which' : 'If it is a hosted tool, it'
          } needs a Unisoul API key. ${howToGoHosted}`,
        );
      }
      const result = await runToolLocal(id, input, {
        registry,
        ...(fetcher ? { fetcher } : {}),
        ...(o?.signal ? { signal: o.signal } : {}),
      });
      return { mode, result };
    },
  };
}
