/**
 * Minimal JSON-RPC 2.0 and MCP protocol helpers for the local stdio server.
 *
 * These mirror the subset of the hosted Gateway's private `mcp-core` package that a
 * stdio server needs, so this package has no dependency on hosted code and can be
 * published on its own. Keep the shapes in step with the MCP spec, not with the Gateway.
 */

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: JsonRpcErrorObject;
}

export const JSON_RPC_ERRORS = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  /** MCP: `resources/read` for a URI the server does not have. */
  RESOURCE_NOT_FOUND: -32002,
} as const;

/** MCP protocol version this server reports on `initialize`. */
export const MCP_PROTOCOL_VERSION = '2025-03-26';

/** MCP tool annotations. Only the fields the spec and common clients use are kept. */
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
  /** Extension metadata, such as the MCP Apps View a tool opens (`ui.resourceUri`). */
  _meta?: Record<string, unknown>;
}

export type McpToolContent =
  | { type: 'text'; text: string }
  /** `data` is the image in base64. */
  | { type: 'image'; data: string; mimeType: string };

export interface McpToolCallResult {
  content: McpToolContent[];
  /** The result as data, for hosts and Views that read it. `content` stays the fallback. */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export class JsonRpcParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonRpcParseError';
  }
}

export function parseJsonRpcRequest(body: unknown): JsonRpcRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new JsonRpcParseError('JSON-RPC body must be an object');
  }
  const record = body as Record<string, unknown>;
  if (record.jsonrpc !== '2.0') {
    throw new JsonRpcParseError('jsonrpc must be "2.0"');
  }
  if (typeof record.method !== 'string' || record.method.length === 0) {
    throw new JsonRpcParseError('method must be a non-empty string');
  }
  const id = record.id;
  if (id !== undefined && id !== null && typeof id !== 'string' && typeof id !== 'number') {
    throw new JsonRpcParseError('id must be a string, number, or null');
  }
  return {
    jsonrpc: '2.0',
    id: id as JsonRpcId | undefined,
    method: record.method,
    params: record.params,
  };
}

/**
 * A notification gets no response. Clients often send `id: null` on `notifications/*`
 * even though JSON-RPC notifications omit `id`; treat both as accepted no-ops.
 */
export function shouldAcceptMcpNotification(request: JsonRpcRequest): boolean {
  return request.method.startsWith('notifications/') || request.id === undefined;
}

export function jsonRpcSuccess(id: JsonRpcId, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

export function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcFailure {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}
