import type { McpToolContent } from './jsonrpc.js';

/**
 * A tool result with its own content blocks. Tools normally return a payload that
 * the server sends as JSON text; a tool returns this instead when the text is a
 * summary for people and the data travels as `structuredContent`, or when the
 * result has an image.
 */
export class ToolOutput {
  readonly content: McpToolContent[];
  /** Left out for an image: some hosts show the Agent only this when it is there. */
  readonly structuredContent: Record<string, unknown> | undefined;

  constructor(content: string | McpToolContent[], structuredContent?: Record<string, unknown>) {
    this.content = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    this.structuredContent = structuredContent;
  }
}
