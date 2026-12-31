# Changelog

## 0.3.12 - 2026-12-31

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.11 - 2026-12-29

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.10 - 2026-12-29

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.9 - 2026-12-27

- **First public release (#61, #62, `TOOLS-827`, `TOOLS-828`).** A declarative tool catalog (`createToolRegistry`, `searchTools`, `inspectTool`) and `runToolLocal` for running tools on your own machine.
- **Six free SEO and AEO tools (#61).** `seo_page_audit`, `aeo_crawler_access`, `structured_data_check`, `aeo_content_readiness`, `link_health_check` and `seo_site_snapshot`, each with a 0-100 score and findings ranked by impact with a fix. The pure analyzers are exported from `@unisoul-ai/tools/seo`.
- **SSRF-safe fetcher (#61).** `createNodeFetcher()` allows HTTPS on port 443 only, blocks private, loopback, link-local and other reserved addresses, connects only to the checked addresses, re-checks every redirect hop, and caps body size and time.
- **Hosted client (#62).** `@unisoul-ai/tools/client` calls the hosted Unisoul Tools API with a Unisoul API key (`search`, `inspect`, `run`, `usage`), with typed errors that never contain the key. `createToolsAccess` picks local or hosted mode the way the CLI and MCP server do.
- **Skill (#62).** `skills/unisoul-tools/SKILL.md` ships with the package and teaches an Agent to search, inspect and run tools.
