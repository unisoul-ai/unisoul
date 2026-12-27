import type { Fetcher, Finding, ToolDefinition, ToolSearchResult } from '@unisoul-ai/tools';
import {
  createToolsAccess,
  createToolsClient,
  resolveToolsSettings,
  ToolsKeyRequiredError,
  type FetchLike,
  type ToolsMode,
  type ToolsRunResponse,
  type ToolsUsageResponse,
} from '@unisoul-ai/tools/client';
import { UsageError } from './usage.js';

export interface ToolsCommandValues {
  category?: string;
  limit?: string;
  url?: string;
  input?: string;
  local?: boolean;
  'api-url'?: string;
  json?: boolean;
}

export interface ToolsCommandIo {
  stdout: (text: string) => void;
  env: Record<string, string | undefined>;
  /** Overrides the network fetch for the hosted API. */
  fetch?: FetchLike;
  /** Overrides how local tools read pages. */
  toolFetcher?: Fetcher;
}

const MODE_TEXT: Record<ToolsMode, string> = {
  local: 'Mode: local (free tools, run on this machine)',
  hosted: 'Mode: hosted (Unisoul API)',
};

/** Reports quote the audited page, so control characters must not reach the terminal. */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

function price(pricing: ToolSearchResult['pricing']): string {
  if (pricing.kind === 'free') return 'free';
  const cost = pricing.price;
  return cost ? `${cost.amount} ${cost.currency} per ${cost.unit}` : 'paid';
}

function searchText(results: ToolSearchResult[]): string[] {
  if (results.length === 0) return ['No tools found.'];
  return results.map(
    (t) => `${t.id}  ${t.name} [${t.category}, ${price(t.pricing)}]: ${t.summary}`,
  );
}

function inspectText(tool: ToolDefinition): string[] {
  const required = tool.input_schema.required ?? [];
  const inputs = Object.entries(tool.input_schema.properties ?? {}).map(([name, field]) => {
    const type = field.type ? [field.type].flat().join(' or ') : 'any';
    return `  ${name} (${type}${required.includes(name) ? ', required' : ''})${
      field.description ? `: ${field.description}` : ''
    }`;
  });
  return [
    `${tool.id}  ${tool.name} ${tool.version} [${tool.category}, ${price(tool.pricing)}]`,
    tool.description,
    'Input:',
    ...inputs,
    ...(tool.example
      ? [`Example: unisoul tools run ${tool.id} --input '${JSON.stringify(tool.example.input)}'`]
      : []),
  ];
}

function findingText(finding: Finding, index: number): string[] {
  return [
    `  ${index + 1}. [${finding.severity}, -${finding.impact}] ${finding.title}`,
    `     ${finding.detail}`,
    `     Fix: ${finding.fix}`,
  ];
}

function runText(id: string, { result, run_id: runId }: ToolsRunResponse): string[] {
  const head = runId ? [`Run: ${runId}`] : [];
  // A hosted tool that is not an audit has its own output shape.
  if (typeof result.score !== 'number' || !Array.isArray(result.findings)) {
    return [...head, `Tool: ${id}`, JSON.stringify(result, null, 2)];
  }
  const findings = result.findings as Finding[];
  return [
    ...head,
    `Tool: ${String(result.tool_id)} ${String(result.tool_version)}`,
    `Target: ${String(result.target)}`,
    `Score: ${result.score}/100`,
    String(result.summary),
    ...(findings.length > 0
      ? ['Fixes, most important first:', ...findings.flatMap(findingText)]
      : ['No problems found.']),
  ];
}

function usageText(usage: ToolsUsageResponse): string[] {
  return [
    `Period: ${usage.period_start} to ${usage.period_end}`,
    `Runs: ${usage.runs}${usage.run_limit === null ? '' : ` of ${usage.run_limit}`}`,
    ...usage.by_tool.map((entry) => `  ${entry.tool_id}: ${entry.runs}`),
  ];
}

function runInput(values: ToolsCommandValues): Record<string, unknown> {
  if ((values.url === undefined) === (values.input === undefined)) {
    throw new UsageError('tools run needs either --url <url> or --input <json>.');
  }
  if (values.input === undefined) return { url: values.url };
  let input: unknown;
  try {
    input = JSON.parse(values.input);
  } catch {
    input = null;
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new UsageError('--input must be a JSON object, for example \'{"url":"example.com"}\'.');
  }
  return input as Record<string, unknown>;
}

function limitOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new UsageError('--limit must be a positive whole number.');
  }
  return limit;
}

function onlyToolId(action: string, rest: string[]): string {
  const [id, ...extra] = rest;
  if (!id || extra.length > 0) throw new UsageError(`tools ${action} needs one tool id.`);
  return id;
}

/** `unisoul tools search | inspect | run | usage`. */
export async function cmdTools(
  positionals: string[],
  values: ToolsCommandValues,
  io: ToolsCommandIo,
  userAgent: string,
): Promise<number> {
  const [action, ...rest] = positionals;
  const settings = resolveToolsSettings({
    ...io.env,
    ...(values['api-url'] ? { UNISOUL_API_URL: values['api-url'] } : {}),
  });
  const network = { userAgent, ...(io.fetch ? { fetch: io.fetch } : {}) };
  const open = () =>
    createToolsAccess({
      ...settings,
      ...network,
      local: values.local === true,
      ...(io.toolFetcher ? { fetcher: io.toolFetcher } : {}),
    });
  const print = <T extends { mode: ToolsMode }>(answer: T, lines: (answer: T) => string[]) => {
    io.stdout(
      values.json
        ? `${JSON.stringify(answer, null, 2)}\n`
        : `${clean([MODE_TEXT[answer.mode], ...lines(answer)].join('\n'))}\n`,
    );
    return 0;
  };

  switch (action) {
    case 'search': {
      const query = rest.join(' ');
      const limit = limitOf(values.limit);
      const answer = await open().search({
        ...(query ? { query } : {}),
        ...(values.category ? { category: values.category } : {}),
        ...(limit ? { limit } : {}),
      });
      return print(answer, ({ results }) => searchText(results));
    }
    case 'inspect':
      return print(await open().inspect(onlyToolId(action, rest)), ({ tool }) => inspectText(tool));
    case 'run': {
      const id = onlyToolId(action, rest);
      const answer = await open().run({ tool_id: id, input: runInput(values) });
      return print(answer, (run) => runText(id, run));
    }
    case 'usage': {
      if (rest.length > 0) throw new UsageError('tools usage takes no arguments.');
      if (values.local) {
        throw new UsageError('tools usage is about the hosted API, so it does not take --local.');
      }
      if (!settings.apiKey) {
        throw new ToolsKeyRequiredError(
          'tools usage needs a Unisoul API key. Set UNISOUL_API_KEY. Local runs are free and not counted.',
        );
      }
      const client = createToolsClient({ ...settings, ...network, apiKey: settings.apiKey });
      return print({ mode: 'hosted' as const, ...(await client.usage()) }, usageText);
    }
    default:
      throw new UsageError('tools takes search, inspect, run or usage.');
  }
}
