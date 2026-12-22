/**
 * The workspace context resource: the workspace's Knowledge Hubs as one
 * Markdown document. The text comes from `@unisoul-ai/memory`, so every server
 * that serves this resource returns the same document.
 */
import {
  WORKSPACE_CONTEXT_MIME_TYPE,
  WORKSPACE_CONTEXT_URI,
  workspaceContextMarkdown,
  type MemoryStore,
} from '@unisoul-ai/memory';
import { TOOL_NAMES } from './tool-names.js';

export { WORKSPACE_CONTEXT_MIME_TYPE, WORKSPACE_CONTEXT_URI };

/** The entry in `resources/list`. */
export const WORKSPACE_CONTEXT_RESOURCE = {
  uri: WORKSPACE_CONTEXT_URI,
  name: 'workspace-context',
  title: 'Workspace context',
  description:
    "This workspace's Knowledge Hubs: each hub with a summary and its linked records. Read it before company, product or marketing work.",
  mimeType: WORKSPACE_CONTEXT_MIME_TYPE,
} as const;

/** The document as resource contents, for the `contents` of a `resources/read` result. */
export async function workspaceContextContents(
  store: MemoryStore,
): Promise<{ uri: string; mimeType: string; text: string }> {
  return {
    uri: WORKSPACE_CONTEXT_URI,
    mimeType: WORKSPACE_CONTEXT_MIME_TYPE,
    text: await workspaceContextMarkdown(store, {
      readTool: TOOL_NAMES.memory,
      writeTool: TOOL_NAMES.memoryWrite,
    }),
  };
}
