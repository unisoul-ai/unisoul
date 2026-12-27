import { ToolError } from '../errors.js';

export interface ToolsApiErrorOptions {
  details?: Record<string, unknown>;
  requestId?: string | null;
}

/**
 * Any non-success answer from the hosted Tools API, or a failure to get one. The API key is
 * never part of the message or details.
 */
export class ToolsApiError extends ToolError {
  /** HTTP status, or 0 when there was no usable response. */
  readonly status: number;
  readonly details?: Record<string, unknown>;
  readonly requestId: string | null;

  constructor(status: number, code: string, message: string, options: ToolsApiErrorOptions = {}) {
    super(code, message);
    this.name = 'ToolsApiError';
    this.status = status;
    this.details = options.details;
    this.requestId = options.requestId ?? null;
  }
}

/** 401: the API key is missing, invalid or revoked. */
export class ToolsAuthError extends ToolsApiError {
  constructor(message: string, options?: ToolsApiErrorOptions) {
    super(401, 'unauthorized', message, options);
    this.name = 'ToolsAuthError';
  }
}

/** 403: the key is valid but may not do this. */
export class ToolsForbiddenError extends ToolsApiError {
  constructor(message: string, options?: ToolsApiErrorOptions) {
    super(403, 'forbidden', message, options);
    this.name = 'ToolsForbiddenError';
  }
}

/** What the rate-limit headers said. Every field is null when its header was not sent. */
export interface RateLimitInfo {
  /** `Retry-After` in seconds. An HTTP date is turned into seconds from now. */
  retry_after_seconds: number | null;
  /** From `X-RateLimit-Limit` or `RateLimit-Limit`. */
  limit: number | null;
  /** From `X-RateLimit-Remaining` or `RateLimit-Remaining`. */
  remaining: number | null;
  /** From `X-RateLimit-Reset` or `RateLimit-Reset`, as sent. */
  reset: number | null;
  /** Every `X-RateLimit-*` and `RateLimit*` header as sent, by lower-case name. */
  headers: Record<string, string>;
}

/** 429: wait `rateLimit.retry_after_seconds` before trying again. */
export class ToolsRateLimitError extends ToolsApiError {
  readonly rateLimit: RateLimitInfo;

  constructor(message: string, rateLimit: RateLimitInfo, options: ToolsApiErrorOptions = {}) {
    super(429, 'rate_limited', message, {
      ...options,
      details: { ...options.details, ...rateLimit },
    });
    this.name = 'ToolsRateLimitError';
    this.rateLimit = rateLimit;
  }
}

/** No response arrived: DNS, connection or TLS failure (`network_error`), or `aborted`. */
export class ToolsNetworkError extends ToolsApiError {
  constructor(code: 'network_error' | 'aborted', message: string) {
    super(0, code, message);
    this.name = 'ToolsNetworkError';
  }
}

/** The tool or command only works with the hosted API, and this call is not using it. */
export class ToolsKeyRequiredError extends ToolError {
  constructor(message: string) {
    super('api_key_required', message);
    this.name = 'ToolsKeyRequiredError';
  }
}
