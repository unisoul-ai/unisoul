# Changelog

## 0.3.12 - 2026-12-31

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.11 - 2026-12-29

- **Richer wake payload (#66).** `TaskWakePayload` (`dispatch_task.wake`) gains optional `target_name` and `profile_slug`, left out when the target has none. Treat a missing field and `null` the same. The existing fields, headers and signature are unchanged, and the payload still never carries the instructions, a URL, a token or a secret.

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

- No changes. Released with the other `@unisoul-ai` packages.

## 0.3.0

- No changes. Released with the other `@unisoul-ai` packages.

## 0.2.1

- `buildTestPayload(now, profile?)` can name the Agent profile whose webhook is being tested.

## 0.2.0

First release on npm. It includes everything below and the 0.2.0-beta.0 notes, which were never published on their own. All `@unisoul-ai` packages are now released together at one version, starting with 0.2.0.

- `verify`'s replay guard keys on the timestamp and signature only. Before, changing the unsigned `X-Unisoul-Delivery` header let a captured request pass again within the tolerance window.
- `verify` throws a clear `TypeError` when the signing secret is empty or only spaces, before any header check, instead of a Web Crypto `DataError` (or `ok: false` for a whitespace secret). A receiver with a missing secret now fails loudly.
- Behaviour note: a custom shared-storage `ReplayGuard` sees new key strings (`<timestamp>:<digest>`), so keys stored by an older version do not match during a rolling deploy. Two deliveries with byte-identical bodies in the same second now count as one.
- New `WEBHOOK_SECRET_MIN_LENGTH` (32). The README says which headers the signature covers.

## 0.2.0-beta.0 (not published)

- First release: event names, headers, payload builders, HMAC-SHA256 `sign` and `verify` with a timestamp tolerance, a replay guard and constant-time comparison. No dependencies.
