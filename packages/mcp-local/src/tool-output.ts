/**
 * A tool result with its own text and structured content. Tools normally return
 * a payload that the server sends as JSON text; a tool returns this instead when
 * the text is a summary for people and the data travels as `structuredContent`.
 */
export class ToolOutput {
  readonly text: string;
  readonly structuredContent: Record<string, unknown>;

  constructor(text: string, structuredContent: Record<string, unknown>) {
    this.text = text;
    this.structuredContent = structuredContent;
  }
}
