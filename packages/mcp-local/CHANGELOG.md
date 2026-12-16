# Changelog

## 0.1.1

- Directory tools default to the hosted directory at `https://api.unisoul.ai` when `UNISOUL_DIRECTORY_URL` is not set. `UNISOUL_DIRECTORY_FIXTURES=1` still works offline.
- `directory_not_configured` is now returned only when an embedder passes `config.directory = { mode: 'none' }`.
- Depends on `@unisoul-ai/directory-client` 0.1.1.

## 0.1.0

- First release.
