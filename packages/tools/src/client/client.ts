import { DEFAULT_TOOLS_API_URL } from './default-url.js';
import {
  ToolsApiError,
  ToolsAuthError,
  ToolsForbiddenError,
  ToolsNetworkError,
  ToolsRateLimitError,
  type RateLimitInfo,
} from './errors.js';
import type {
  ToolsInspectRequest,
  ToolsInspectResponse,
  ToolsRunRequest,
  ToolsRunResponse,
  ToolsSearchRequest,
  ToolsSearchResponse,
  ToolsUsageResponse,
} from './types.js';

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    redirect?: 'error';
    signal?: AbortSignal;
  },
) => Promise<Response>;

export interface ToolsClientOptions {
  /** Sent as `Authorization: Bearer <key>`. Never part of an error. */
  apiKey: string;
  /** API origin, without `/v1`. https, or http on this machine. Defaults to `DEFAULT_TOOLS_API_URL`. */
  baseUrl?: string;
  /** Defaults to `globalThis.fetch`. */
  fetch?: FetchLike;
  /** Sent as `User-Agent` where the runtime allows it. */
  userAgent?: string;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isSearch = (v: Json) =>
  Array.isArray(v.results) &&
  v.results.every(
    (r) =>
      isObject(r) &&
      typeof r.id === 'string' &&
      typeof r.name === 'string' &&
      typeof r.summary === 'string' &&
      typeof r.category === 'string' &&
      isObject(r.pricing),
  );
const isInspect = (v: Json) =>
  isObject(v.tool) &&
  typeof v.tool.id === 'string' &&
  typeof v.tool.name === 'string' &&
  typeof v.tool.description === 'string' &&
  isObject(v.tool.input_schema) &&
  isObject(v.tool.pricing);
const isRun = (v: Json) => isObject(v.result);
const isUsage = (v: Json) =>
  typeof v.period_start === 'string' &&
  typeof v.period_end === 'string' &&
  typeof v.runs === 'number' &&
  (v.run_limit === null || typeof v.run_limit === 'number') &&
  Array.isArray(v.by_tool) &&
  v.by_tool.every(
    (t) => isObject(t) && typeof t.tool_id === 'string' && typeof t.runs === 'number',
  );

function parseBaseUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ToolsApiError(0, 'invalid_base_url', 'The Unisoul API URL is not a valid URL.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    // The key travels in a header, so it must not cross a network in the clear.
    throw new ToolsApiError(
      0,
      'invalid_base_url',
      'The Unisoul API URL must use https (http is allowed for localhost only).',
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ToolsApiError(
      0,
      'invalid_base_url',
      'The Unisoul API URL must not have a user name, password, query or fragment.',
    );
  }
  return url.href.replace(/\/+$/, '');
}

function numberHeader(headers: Headers, ...names: string[]): number | null {
  for (const name of names) {
    const value = headers.get(name)?.trim();
    if (value && Number.isFinite(Number(value))) return Number(value);
  }
  return null;
}

function retryAfterSeconds(headers: Headers): number | null {
  const value = headers.get('retry-after')?.trim();
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds : null;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function rateLimitInfo(headers: Headers): RateLimitInfo {
  return {
    retry_after_seconds: retryAfterSeconds(headers),
    limit: numberHeader(headers, 'x-ratelimit-limit', 'ratelimit-limit'),
    remaining: numberHeader(headers, 'x-ratelimit-remaining', 'ratelimit-remaining'),
    reset: numberHeader(headers, 'x-ratelimit-reset', 'ratelimit-reset'),
    headers: Object.fromEntries([...headers].filter(([name]) => /^(x-)?ratelimit/.test(name))),
  };
}

/** Client for the hosted Tools API (`/v1/tools/*`). */
export class ToolsClient {
  readonly baseUrl: string;
  readonly #apiKey: string;
  readonly #fetch: FetchLike;
  readonly #userAgent: string | undefined;

  constructor(options: ToolsClientOptions) {
    this.#apiKey = options.apiKey.trim();
    if (!this.#apiKey) {
      throw new ToolsAuthError('A Unisoul API key is required. Set UNISOUL_API_KEY.');
    }
    // `fetch` quotes a header value it refuses, so a malformed key must not get that far.
    if (!/^[\x21-\x7e]+$/.test(this.#apiKey)) {
      throw new ToolsAuthError(
        'The Unisoul API key has characters a key cannot have. Check UNISOUL_API_KEY.',
      );
    }
    this.baseUrl = parseBaseUrl(options.baseUrl ?? DEFAULT_TOOLS_API_URL);
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#userAgent = options.userAgent;
  }

  /** `POST /v1/tools/search` */
  search(request: ToolsSearchRequest = {}, options?: RequestOptions): Promise<ToolsSearchResponse> {
    return this.#request('POST', 'search', isSearch, options, request);
  }

  /** `POST /v1/tools/inspect` */
  inspect(request: ToolsInspectRequest, options?: RequestOptions): Promise<ToolsInspectResponse> {
    return this.#request('POST', 'inspect', isInspect, options, request);
  }

  /** `POST /v1/tools/run`. Never retried, because a run can count against usage. */
  run(request: ToolsRunRequest, options?: RequestOptions): Promise<ToolsRunResponse> {
    return this.#request('POST', 'run', isRun, options, request);
  }

  /** `GET /v1/tools/usage`. GET because it only reads and takes no input. */
  usage(options?: RequestOptions): Promise<ToolsUsageResponse> {
    return this.#request('GET', 'usage', isUsage, options);
  }

  #redact(text: string): string {
    return text.replaceAll(this.#apiKey, '[redacted]');
  }

  #networkError(error: unknown, signal: AbortSignal | undefined): ToolsNetworkError {
    if (signal?.aborted) return new ToolsNetworkError('aborted', 'The request was cancelled.');
    // Node's fetch says only "fetch failed"; the reason is in `cause`.
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const reason = cause instanceof Error && cause.message ? cause.message : 'unknown error';
    return new ToolsNetworkError(
      'network_error',
      this.#redact(`Could not reach the Unisoul API at ${this.baseUrl}: ${reason}`),
    );
  }

  async #request<T>(
    method: 'GET' | 'POST',
    action: string,
    check: (value: Json) => boolean,
    options: RequestOptions = {},
    body?: object,
  ): Promise<T> {
    let response: Response;
    let text: string;
    try {
      response = await this.#fetch(`${this.baseUrl}/v1/tools/${action}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.#apiKey}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
          ...(this.#userAgent ? { 'user-agent': this.#userAgent } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        // The API does not redirect, and the key must not follow one.
        redirect: 'error',
        ...(options.signal ? { signal: options.signal } : {}),
      });
      text = await response.text();
    } catch (error) {
      throw this.#networkError(error, options.signal);
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    if (!response.ok) throw this.#toError(response, value);
    if (!isObject(value) || !check(value)) {
      throw new ToolsApiError(
        response.status,
        'invalid_response',
        `${method} /v1/tools/${action} returned a response this client does not understand.`,
        { requestId: response.headers.get('x-request-id') },
      );
    }
    return value as T;
  }

  /** Reads `{ "error": { "code", "message", "details" } }`, the same body the directory API sends. */
  #toError(response: Response, value: unknown): ToolsApiError {
    const { status, headers } = response;
    const error = isObject(value) && isObject(value.error) ? value.error : {};
    const sent = typeof error.message === 'string' ? this.#redact(error.message) : null;
    const options = {
      requestId: headers.get('x-request-id'),
      ...(isObject(error.details)
        ? {
            details: JSON.parse(JSON.stringify(error.details), (_key, item: unknown) =>
              typeof item === 'string' ? this.#redact(item) : item,
            ) as Json,
          }
        : {}),
    };
    if (status === 401) {
      return new ToolsAuthError(
        `${sent ?? 'The Unisoul API key is missing or not valid.'} Check UNISOUL_API_KEY.`,
        options,
      );
    }
    if (status === 403) {
      return new ToolsForbiddenError(
        sent ?? 'This Unisoul API key is not allowed to do that.',
        options,
      );
    }
    if (status === 429) {
      const info = rateLimitInfo(headers);
      const wait =
        info.retry_after_seconds === null
          ? 'Wait before you try again.'
          : `Try again in ${info.retry_after_seconds} seconds.`;
      return new ToolsRateLimitError(
        `${sent ?? 'The Unisoul API rate limit was reached.'} ${wait}`,
        info,
        options,
      );
    }
    return new ToolsApiError(
      status,
      typeof error.code === 'string' ? this.#redact(error.code) : `http_${status}`,
      sent ?? `The Unisoul API request failed with HTTP ${status}.`,
      options,
    );
  }
}

export function createToolsClient(options: ToolsClientOptions): ToolsClient {
  return new ToolsClient(options);
}
