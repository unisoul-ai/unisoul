# Changelog

## 0.2.0-beta.0

- First release: handoff targets, grants and the task lifecycle (`approved` → `claimed` → `fired` or `fire_unknown` → `succeeded`, `failed` or `timed_out`) with the never-retry rule.
- `HandoffStore` interface with `SqliteHandoffStore` (`node:sqlite`) and `InMemoryHandoffStore`.
- Providers: Claude Code routine (experimental) and signed webhook. Tokens and secrets in owner-only files (`FileSecretStore`).
- `HandoffService`, a local runner for expiry and result webhooks, and transport-agnostic `dispatch_task`, `get_dispatch_task`, `read_task` and `report_result` tools.
