import type { ToolInspectResult, ToolRunResult, ToolSearchResult } from '../types.js';

/** `POST /v1/tools/search` body. An empty query lists everything. */
export interface ToolsSearchRequest {
  query?: string;
  category?: string;
  limit?: number;
}

export interface ToolsSearchResponse {
  results: ToolSearchResult[];
}

/** `POST /v1/tools/inspect` body. */
export interface ToolsInspectRequest {
  tool_id: string;
}

export type ToolsInspectResponse = ToolInspectResult;

/** `POST /v1/tools/run` body. `input` follows the tool's `input_schema`. */
export interface ToolsRunRequest {
  tool_id: string;
  input: Readonly<Record<string, unknown>>;
}

/**
 * Audit tools return a `ToolRunResult`, the same as a local run. Other hosted tools return
 * whatever their `output_schema` describes.
 */
export type ToolsRunOutput = ToolRunResult | Record<string, unknown>;

export interface ToolsRunResponse {
  /** Id of the hosted run, when the API records one. */
  run_id?: string;
  result: ToolsRunOutput;
}

/** `GET /v1/tools/usage`: runs counted against this key in the current period. */
export interface ToolsUsageResponse {
  /** ISO 8601. */
  period_start: string;
  /** ISO 8601. */
  period_end: string;
  runs: number;
  /** Null when the plan has no run limit. */
  run_limit: number | null;
  by_tool: { tool_id: string; runs: number }[];
}
