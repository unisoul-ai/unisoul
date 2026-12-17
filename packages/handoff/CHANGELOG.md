# Changelog

## 0.2.0

First release on npm. 0.2.0-beta.0 was never published; this release has everything below plus the 0.2.0-beta.0 notes. All `@unisoul-ai` packages are now released together at one version, starting with 0.2.0.

- A caller-supplied signing secret for a signed-webhook target must be at least 32 characters with no spaces, in `addTarget` and `setTargetToken`. A blank secret still gets a generated one, and a generated secret is now always returned.
- `removeResultWebhook` and `revoke` trim the Agent name like `setResultWebhook` and `grant`, so the webhook's secret file and the grant are really removed.
- `isUnderUnisoulHome` counts a file whose name starts with `..` (such as `$UNISOUL_HOME/..handoff.db`) as inside the home; only `..` itself or `../` is outside.

## 0.2.0-beta.0

- First release: handoff targets, grants and the task lifecycle (`approved` → `claimed` → `fired` or `fire_unknown` → `succeeded`, `failed` or `timed_out`) with the never-retry rule.
- `HandoffStore` interface with `SqliteHandoffStore` (`node:sqlite`) and `InMemoryHandoffStore`.
- Providers: Claude Code routine (experimental) and signed webhook. Tokens and secrets in owner-only files (`FileSecretStore`).
- `HandoffService`, a local runner for expiry and result webhooks, and transport-agnostic `dispatch_task`, `get_dispatch_task`, `read_task` and `report_result` tools.
