/**
 * Catalog and result types. Everything here is plain JSON data (snake_case fields), so a
 * definition can come from this package or from a remote catalog without code changes.
 */

/** The JSON Schema subset used by tool definitions and checked by `validateSchema`. */
export interface JsonSchema {
  type?: JsonSchemaType | readonly JsonSchemaType[];
  description?: string;
  properties?: Readonly<Record<string, JsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  enum?: readonly (string | number | boolean | null)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  default?: unknown;
}

export type JsonSchemaType =
  'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

export interface ToolPricing {
  kind: 'free' | 'paid';
  /** Caps per run, for example `{ "links_per_run": 50 }`. */
  limits: Readonly<Record<string, number>>;
  /** Only for paid tools. */
  price?: { amount: number; currency: string; unit: string };
}

export interface ToolExample {
  description: string;
  input: Readonly<Record<string, unknown>>;
}

export interface ToolDefinition {
  /** Stable id, for example `seo_page_audit`. */
  id: string;
  name: string;
  /** One line for search results. */
  summary: string;
  description: string;
  category: string;
  tags: readonly string[];
  version: string;
  input_schema: JsonSchema;
  output_schema: JsonSchema;
  pricing: ToolPricing;
  /** True when `runToolLocal` can run it on this machine. */
  local: boolean;
  example: ToolExample;
}

export interface ToolSearchResult {
  id: string;
  name: string;
  summary: string;
  category: string;
  tags: readonly string[];
  version: string;
  pricing: ToolPricing;
  local: boolean;
  /** Match strength. Higher is better; 0 when the search had no query. */
  relevance: number;
}

export interface ToolInspectResult {
  tool: ToolDefinition;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface Finding {
  id: string;
  /** The check that raised it. */
  check: string;
  severity: Severity;
  /** Score points (0-100) this finding costs. Findings are sorted by it, highest first. */
  impact: number;
  title: string;
  detail: string;
  /** What to change. */
  fix: string;
  evidence?: string[];
  /** Pages affected, for reports that cover more than one page. */
  pages?: string[];
}

export interface CheckResult {
  id: string;
  title: string;
  status: 'pass' | 'warn' | 'fail' | 'not_applicable';
  weight: number;
  /** Share of the weight earned, 0-1. */
  earned: number;
}

export interface FetchMetadata {
  url: string;
  final_url: string | null;
  /** Null when no response arrived; see `error`. */
  status: number | null;
  redirects: { url: string; status: number }[];
  content_type: string | null;
  bytes: number;
  truncated: boolean;
  user_agent: string;
  error: string | null;
}

export interface ToolRunResult<TData = Record<string, unknown>> {
  tool_id: string;
  tool_version: string;
  /** The URL audited, after redirects. */
  target: string;
  /** 0-100. The same fetched content always gives the same score. */
  score: number;
  summary: string;
  /** Ranked by impact, highest first. */
  findings: Finding[];
  checks: CheckResult[];
  data: TData;
  fetches: FetchMetadata[];
}
