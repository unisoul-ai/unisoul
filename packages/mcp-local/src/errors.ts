import { KnowledgeServiceError } from '@unisoul-ai/knowledge';
import { PersonaError } from '@unisoul-ai/persona-spec';
import {
  DirectoryError,
  DirectoryRateLimitError,
  DirectoryRevokedError,
  DirectorySourceFetchError,
} from '@unisoul-ai/directory-client';
import { EngineError } from '@unisoul-ai/engine';
import { HandoffError } from '@unisoul-ai/handoff';
import { MemoryError, memoryErrorBody } from '@unisoul-ai/memory';
import { ToolError as CoreToolError, ToolInputError } from '@unisoul-ai/tools';
import { ToolsApiError } from '@unisoul-ai/tools/client';

/** A tool call that failed in a way the Agent can read and act on. */
export class ToolError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.details = details;
  }
}

export interface ToolErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

function body(code: string, message: string, details?: Record<string, unknown>): ToolErrorBody {
  return details && Object.keys(details).length > 0
    ? { code, message, details }
    : { code, message };
}

/** Turn any error raised inside a tool into a stable `{ code, message, details }` body. */
export function toToolErrorBody(error: unknown): ToolErrorBody {
  if (error instanceof ToolError) {
    return body(error.code, error.message, error.details);
  }
  if (error instanceof DirectoryRevokedError) {
    const replacement = error.revocation.replacement_revision;
    return body(
      'revoked',
      `${error.message} This version was revoked and was not saved.${
        replacement ? ` Use revision ${replacement} instead.` : ''
      }`,
      { revocation: error.revocation },
    );
  }
  if (error instanceof DirectorySourceFetchError) {
    return body(
      'source_fetch_required',
      `${error.message} This skill's licence only allows fetching it from its publisher, which this server does not do. Nothing was pinned.`,
      { licence: error.licence },
    );
  }
  if (error instanceof DirectoryRateLimitError) {
    return body('rate_limited', error.message, { retry_after_seconds: error.retryAfterSeconds });
  }
  if (error instanceof DirectoryError) {
    return body(error.code, error.message, error.details);
  }
  if (
    error instanceof KnowledgeServiceError ||
    error instanceof EngineError ||
    error instanceof PersonaError
  ) {
    return body(error.code, error.message, error.details);
  }
  if (error instanceof MemoryError) {
    const memory = memoryErrorBody(error);
    return body(memory.code, memory.message, memory.details);
  }
  if (error instanceof HandoffError) {
    return body(error.code, error.message, error.details);
  }
  if (error instanceof ToolsApiError) {
    return body(error.code, error.message, error.details);
  }
  if (error instanceof ToolInputError) {
    return body(error.code, error.message, { issues: error.issues });
  }
  if (error instanceof CoreToolError) {
    return body(error.code, error.message);
  }
  if (error instanceof TypeError) {
    // `fetch` rejects with a TypeError when the host cannot be reached.
    return body('directory_unreachable', `Could not reach the directory: ${error.message}`);
  }
  return body('internal_error', error instanceof Error ? error.message : 'Unexpected error.');
}
