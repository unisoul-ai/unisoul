# Changelog

## 0.1.1

- Directory commands default to the hosted directory at `https://api.unisoul.ai` when neither `--base-url` nor `UNISOUL_DIRECTORY_URL` is set. `--fixtures` still works offline.
- `unisoul mcp` passes the same default to the local MCP server.
- Help and the unreachable-directory message no longer say the public directory API is not served.
- Depends on `@unisoul-ai/directory-client` and `@unisoul-ai/mcp-local` 0.1.1.

## 0.1.0

- First release.
