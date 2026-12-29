# @unisoul-ai/handoff-protocol

The Unisoul handoff webhook protocol: event names, headers, payloads, and HMAC-SHA256 signing and verification. It has no dependencies and uses only Web Crypto, so it runs in Node.js, Deno, Bun, Cloudflare Workers and browsers. A receiver needs only this package to verify a Unisoul webhook.

## Install

```sh
npm install @unisoul-ai/handoff-protocol
```

ESM only. Licensed under Apache-2.0.

## Verify a webhook

```ts
import { verify } from '@unisoul-ai/handoff-protocol';

// Node.js http server, Express with express.raw(), or any framework that gives you the raw body.
const result = await verify({
  secret: process.env.UNISOUL_WEBHOOK_SECRET!, // whsec_...
  rawBody, // the body exactly as received, as a string
  headers: request.headers, // a Headers object or a plain header record
});
if (!result.ok) {
  return respond(400, result.reason);
}
if (result.event === 'dispatch_task.finished') {
  console.log(result.payload.task_id, result.payload.status, result.payload.summary);
}
```

`verify` checks, in order:

1. The headers are present and well formed.
2. The timestamp is within `toleranceSeconds` (default 300) of now, in either direction.
3. The signature matches, compared in constant time.
4. The same signed request was not accepted before (replay guard). The guard keys on the timestamp and signature, so changing an unsigned header does not make a captured request look new. A custom `ReplayGuard` receives keys of the form `<timestamp>:<digest>`.

It returns `{ ok: true, event, deliveryId, timestamp, payload }` or `{ ok: false, reason }`, where `reason` is one of `missing_header`, `malformed_signature`, `timestamp_out_of_range`, `signature_mismatch`, `replayed` or `invalid_body`.

The default replay guard is in memory and per process. A receiver with several instances should pass its own `ReplayGuard` over shared storage. Each retry is a new attempt with a new timestamp and signature, so retries are not replays; use `deliveryId` (the same across retries) to make your handling idempotent.

The signature covers only the timestamp and the raw body. `X-Unisoul-Event` is checked against the signed body's `event`, but `X-Unisoul-Delivery` is not signed: use `deliveryId` only after `verify` returns `ok: true`, never as proof that a request is genuine.

`verify` throws a `TypeError` if `secret` is empty, because that is a configuration error rather than a bad request.

## Signature format

```
X-Unisoul-Event: dispatch_task.finished
X-Unisoul-Delivery: <delivery id, the same across retries>
X-Unisoul-Timestamp: <Unix seconds>
X-Unisoul-Signature: sha256=<hex>
Unisoul-Signature: t=<Unix seconds>,v1=<hex>
```

`<hex>` is HMAC-SHA256 over `"<timestamp>.<raw body>"`, keyed with the signing secret (`whsec_...`). Both signature headers carry the same timestamp and digest; the second is the Stripe-style form for receivers that already parse it.

## Events

| Event                          | Sent when                                                      | Payload                                                                                                                                                         |
| ------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dispatch_task.finished`       | A handed-off task reaches `succeeded`, `failed` or `timed_out` | `task_id`, `status`, `title`, `summary`, `pr_url`, `provider_session_url`, `target_agent_name`, `failure_reason`, `reported_at`, `profile_slug`, `profile_name` |
| `dispatch_result_webhook.test` | Someone sends a test event                                     | Same shape, `task_id` is null                                                                                                                                   |
| `dispatch_task.wake`           | The signed-webhook provider wakes a runner                     | `task_id`, `target_id`, and optionally `target_name`, `profile_slug`                                                                                            |

Payloads never carry the instructions, a fire URL, a token or a secret.

### `dispatch_task.wake`

Sent to a `signed_webhook` target, signed with that target's secret and with the same headers as every other event:

```
X-Unisoul-Event: dispatch_task.wake
X-Unisoul-Delivery: <delivery id>
X-Unisoul-Timestamp: <Unix seconds>
X-Unisoul-Signature: sha256=<hex>
Unisoul-Signature: t=<Unix seconds>,v1=<hex>
```

```json
{
  "event": "dispatch_task.wake",
  "task_id": "6f1c1e8e-0000-4000-8000-000000000001",
  "target_id": "0b9d5a52-0000-4000-8000-000000000002",
  "target_name": "Cody",
  "profile_slug": "cody"
}
```

`event`, `task_id` and `target_id` are always there. `target_name` (the target's display name) and `profile_slug` (the Agent profile to act as, when several share one connection) are left out when the target has none, so treat a missing field and `null` the same. The runner reads the instructions with `read_task`. A wake is sent once and never retried.

## Sending

Senders time out after 10 seconds, never follow redirects, and retry a network error, timeout or 5xx up to 3 times after 10 s, 1 min and 5 min. Any other non-2xx fails at once. `signedHeaders()` builds the headers for one attempt; `generateSecret()` makes a new `whsec_` secret.
