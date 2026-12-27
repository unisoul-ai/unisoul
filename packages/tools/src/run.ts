import { ToolInputError, ToolNotLocalError } from './errors.js';
import { createNodeFetcher, type Fetcher } from './fetcher.js';
import { inspectTool, type ToolRegistry } from './registry.js';
import { validateSchema } from './schema.js';
import { SEO_TOOL_RUNNERS } from './seo/runners.js';
import type { ToolRunResult } from './types.js';

export interface RunToolOptions {
  /** Defaults to `createNodeFetcher()`. */
  fetcher?: Fetcher;
  signal?: AbortSignal;
  /** Where to look the tool up. Tools without an implementation here raise `ToolNotLocalError`. */
  registry?: ToolRegistry;
}

/**
 * Runs one of the package's own tools on this machine. Throws `ToolNotFoundError`,
 * `ToolNotLocalError`, `ToolInputError`, or `FetchError` when the target cannot be fetched.
 */
export async function runToolLocal(
  id: string,
  input: unknown,
  options: RunToolOptions = {},
): Promise<ToolRunResult> {
  const { tool } = inspectTool(id, options.registry ? { registry: options.registry } : {});
  const runner = Object.hasOwn(SEO_TOOL_RUNNERS, id)
    ? SEO_TOOL_RUNNERS[id as keyof typeof SEO_TOOL_RUNNERS]
    : undefined;
  if (!tool.local || !runner) throw new ToolNotLocalError(id);
  const issues = validateSchema(tool.input_schema, input);
  if (issues.length > 0) throw new ToolInputError(issues);
  return runner(input as { url: string }, {
    fetcher: options.fetcher ?? createNodeFetcher(),
    signal: options.signal,
  });
}
