/**
 * Origin of the hosted Unisoul public directory (`/public/v1`). The CLI and the local
 * MCP server use it when no `--base-url` or `UNISOUL_DIRECTORY_URL` is given.
 * `DirectoryClient` itself still takes an explicit `baseUrl`.
 */
export const DEFAULT_DIRECTORY_URL = 'https://api.unisoul.ai';
