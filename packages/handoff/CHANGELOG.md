# Changelog

## 0.3.12 - 2026-12-31

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.11 - 2026-12-29

- **Name a target (#66).** `dispatch()` and the `dispatch_task` tool take `target` (a name, slug or id) as well as `target_id`. An exact id wins, then a slug, then a name; slugs and names ignore case. Only the caller's granted targets are searched, so any other target is refused as `not_granted`. Several matches are refused with `ambiguous_target` and `choices`, which never include a URL or secret. New `listTargetsForCaller` and `resolveTargetForCaller` on `HandoffService`.
- **Behaviour change: loop protection (#66).** A new dispatch is refused, before a task is created, with `self_dispatch_not_allowed` (the target wakes the caller itself: same Agent and same profile) or `ping_loop_detected` (the target's Agent has an open task aimed at the caller). A chain from A to B to C still works. The local stores do not detect loops between two profiles on one connection.
- **Richer wake payload (#66).** A signed webhook wake carries `target_name` and `profile_slug` when the target has them. The README has a webhook receiver guide.
- **Targets and stores (#66).** Targets and `addTarget` gain optional `slug`, `agentProfileId` and `profileSlug`. `HandoffStore` gains optional `listTargetsGrantedTo` and `hasOpenTaskFromTo`, so existing stores still compile; without `hasOpenTaskFromTo`, the loop check between two Agents is skipped.
- **SQLite schema 2 (#66).** An existing `handoff.db` gains three nullable columns when it is opened. After that, `unisoul` 0.3.10 and older refuse to open it, so upgrade every install that shares the file.

## 0.3.10 - 2026-12-29

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.9 - 2026-12-27

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.8 - 2026-12-27

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.7 - 2026-12-26

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.6 - 2026-12-26

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.5 - 2026-12-26

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.4 - 2026-12-25

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.3 - 2026-12-22

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.2 - 2026-12-21

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.1

Two more optional hooks for a hosted service. Local behaviour does not change:

- A URL policy can answer `{ ok: false, retryable: true }` when it could not check a URL just now, for example when its host did not resolve. A result delivery is then retried with backoff instead of failing for good, and fails as `network_error` only once its retries run out. Saving a URL and firing still treat it as a refusal.
- `onDeliveryAttempt`: one `delivery_attempted` event per result webhook attempt in `deliverResults`, with ids, the HTTP status, the outcome class and the delivery's new status, for structured logs. It is waited on for at most a second; an error it throws is logged and ignored. New type `HandoffDeliveryEvent`.

## 0.3.0

- No changes. Released with the other `@unisoul-ai` packages.

## 0.2.1

Optional extension points for a service that runs Handoff for many people. None changes local behaviour:

- `urlPolicy` (`fireUrl`, `webhookUrl`): extra URL rules, checked when a target or webhook is saved and again before every fire and delivery. A policy can only refuse; one that throws refuses. At fire time it refuses before the claim (new refusal reason `fire_url_not_allowed`), so the task stays `approved`.
- Fire caps: `ClaimTaskResult` may be `rate_limited_target` or `rate_limited_workspace` with `retryAfterMs`. The dispatch result and the `dispatch_task` tool pass `retryAfterMs` (`retry_after_ms`) through; the task stays `approved`.
- `onEvent`: one `dispatch_refused` or `dispatch_attempted` event per dispatch, for an audit trail.
- Optional `createdByUserId`, `grantedByUserId`, `approvedByUserId` and `agentProfileId` on targets, grants and tasks, passed to the store by `addTarget`, `grant`, the new `approve` and `dispatch`. The local stores do not keep them.
- Optional `HandoffStore.resolveDelivery` and `SecretStore.getDeliverySecret` route and sign a delivery per Agent profile. `HandoffDelivery.agentProfileId` is optional.
- Optional `HandoffStore.saveResultWebhook` saves a webhook and its secret in one write. `setResultWebhook` takes `secret` (at least 32 characters), `changedBy` and `createdByUserId`.
- `failFromProviderEvent` and the optional `HandoffStore.failTaskFromProviderEvent` fail the live task of a provider session at once. Both local stores support it. New `providerSessionIdVariants`, `normalizeProviderSessionId` and `matchesProviderSession`.
- Depends on `@unisoul-ai/handoff-protocol` 0.2.1.

## 0.2.0

First release on npm. It includes everything below and the 0.2.0-beta.0 notes, which were never published on their own. All `@unisoul-ai` packages are now released together at one version, starting with 0.2.0.

- A caller-supplied signing secret for a signed-webhook target must be at least 32 characters with no spaces, in `addTarget` and `setTargetToken`. A blank secret still gets a generated one, and a generated secret is now always returned.
- `removeResultWebhook` and `revoke` trim the Agent name like `setResultWebhook` and `grant`, so the webhook's secret file and the grant are really removed.
- `isUnderUnisoulHome` counts a file whose name starts with `..` (such as `$UNISOUL_HOME/..handoff.db`) as inside the home; only `..` itself or `../` is outside.
- Depends on `@unisoul-ai/handoff-protocol` 0.2.0.

## 0.2.0-beta.0 (not published)

- First release: handoff targets, grants and the task lifecycle (`approved` → `claimed` → `fired` or `fire_unknown` → `succeeded`, `failed` or `timed_out`) with the never-retry rule.
- `HandoffStore` interface with `SqliteHandoffStore` (`node:sqlite`) and `InMemoryHandoffStore`.
- Providers: Claude Code routine (experimental) and signed webhook. Tokens and secrets in owner-only files (`FileSecretStore`).
- `HandoffService`, a local runner for expiry and result webhooks, and transport-agnostic `dispatch_task`, `get_dispatch_task`, `read_task` and `report_result` tools.
