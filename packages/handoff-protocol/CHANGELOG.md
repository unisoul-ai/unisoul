# Changelog

## 0.2.0

First release on npm. 0.2.0-beta.0 was never published; this release has everything below plus the 0.2.0-beta.0 notes. All `@unisoul-ai` packages are now released together at one version, starting with 0.2.0.

- `verify`'s replay guard keys on the timestamp and signature only. Before, changing the unsigned `X-Unisoul-Delivery` header let a captured request pass again within the tolerance window.
- `verify` throws a clear `TypeError` when the signing secret is empty or only spaces, before any header check, instead of a Web Crypto `DataError` (or `ok: false` for a whitespace secret). A receiver with a missing secret now fails loudly.
- Behaviour note: a custom shared-storage `ReplayGuard` sees new key strings (`<timestamp>:<digest>`), so keys stored by an older version do not match during a rolling deploy. Two deliveries with byte-identical bodies in the same second now count as one.
- New `WEBHOOK_SECRET_MIN_LENGTH` (32). The README says which headers the signature covers.

## 0.2.0-beta.0

- First release: event names, headers, payload builders, HMAC-SHA256 `sign` and `verify` with a timestamp tolerance, a replay guard and constant-time comparison. No dependencies.
