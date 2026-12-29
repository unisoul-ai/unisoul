/**
 * Tool results as MCP `content` blocks. A result's payload is one text block of
 * JSON; `file_content` on an image adds the image as a block of its own.
 */

export interface ToolTextContent {
  type: 'text';
  text: string;
}

export interface ToolImageContent {
  type: 'image';
  /** The bytes in base64. */
  data: string;
  mimeType: string;
}

export type ToolContentBlock = ToolTextContent | ToolImageContent;

export function toolImageContent(bytes: Uint8Array, mimeType: string): ToolImageContent {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  return { type: 'image', data, mimeType };
}

/** The `content` of an MCP tool result for a successful call: the text first, then any images. */
export function memoryToolContent(result: {
  payload: Record<string, unknown>;
  images?: readonly ToolImageContent[];
}): ToolContentBlock[] {
  return [
    { type: 'text', text: JSON.stringify(result.payload, null, 2) },
    ...(result.images ?? []),
  ];
}
