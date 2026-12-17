# Changelog

## Unreleased

- `verify`'s replay guard keys on the timestamp and signature only. Before, changing the unsigned `X-Unisoul-Delivery` header let a captured request pass again within the tolerance window.
- `verify` throws a clear `TypeError` when the signing secret is empty, instead of a Web Crypto `DataError`.
- New `WEBHOOK_SECRET_MIN_LENGTH` (32). The README says which headers the signature covers.

## 0.2.0-beta.0

- First release: event names, headers, payload builders, HMAC-SHA256 `sign` and `verify` with a timestamp tolerance, a replay guard and constant-time comparison. No dependencies.
