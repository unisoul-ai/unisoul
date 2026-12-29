/**
 * The Unisoul handoff webhook protocol: event names, headers, the payload
 * shape and HMAC-SHA256 signing and verification.
 *
 * This module has no dependencies and uses only Web Crypto (`crypto.subtle`)
 * and `TextEncoder`, so it runs in Node.js 20+, Deno, Bun, Cloudflare Workers
 * and browsers. A receiver needs nothing else to verify a Unisoul webhook.
 *
 * Signature: `X-Unisoul-Signature: sha256=<hex>`, where `<hex>` is
 * HMAC-SHA256 over `"<timestamp>.<raw body>"` keyed with the signing secret,
 * and `<timestamp>` is the `X-Unisoul-Timestamp` header (Unix seconds).
 * The same timestamp and digest are also sent Stripe-style as
 * `Unisoul-Signature: t=<timestamp>,v1=<hex>`.
 */

/** Sent to a result webhook when a handed-off task reaches a terminal status. */
export const WEBHOOK_EVENT_TASK_FINISHED = 'dispatch_task.finished';
/** A test delivery. Same payload shape; `task_id` is null. */
export const WEBHOOK_EVENT_TEST = 'dispatch_result_webhook.test';
/** Sent by the signed-webhook provider to wake a runner. Carries ids and routing names only. */
export const WEBHOOK_EVENT_TASK_WAKE = 'dispatch_task.wake';

export const WEBHOOK_EVENTS = [
  WEBHOOK_EVENT_TASK_FINISHED,
  WEBHOOK_EVENT_TEST,
  WEBHOOK_EVENT_TASK_WAKE,
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const WEBHOOK_HEADER_EVENT = 'X-Unisoul-Event';
export const WEBHOOK_HEADER_DELIVERY = 'X-Unisoul-Delivery';
export const WEBHOOK_HEADER_TIMESTAMP = 'X-Unisoul-Timestamp';
export const WEBHOOK_HEADER_SIGNATURE = 'X-Unisoul-Signature';
/** Stripe-style: `t=<timestamp>,v1=<hex>`. Same timestamp, same digest. */
export const WEBHOOK_HEADER_STRIPE_SIGNATURE = 'Unisoul-Signature';

export const WEBHOOK_SIGNATURE_PREFIX = 'sha256=';
/** Signing secrets start with this, so they are easy to spot and scan for. */
export const WEBHOOK_SECRET_PREFIX = 'whsec_';
/** The shortest signing secret a sender accepts. Generated secrets are 49 characters. */
export const WEBHOOK_SECRET_MIN_LENGTH = 32;

/** One request may take this long before it counts as a network error. */
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** Retries after the first attempt, on a network error, a timeout or a 5xx. */
export const WEBHOOK_MAX_RETRIES = 3;
/** Wait before retry 1, 2 and 3. */
export const WEBHOOK_RETRY_BACKOFF_MS = [10_000, 60_000, 300_000] as const;
export const WEBHOOK_URL_MAX_LENGTH = 2_048;
/** Default allowed clock difference between sender and receiver. */
export const WEBHOOK_DEFAULT_TOLERANCE_SECONDS = 300;

/** Task statuses that send `dispatch_task.finished`. */
export const WEBHOOK_TERMINAL_STATUSES = ['succeeded', 'failed', 'timed_out'] as const;
export type WebhookTerminalStatus = (typeof WEBHOOK_TERMINAL_STATUSES)[number];

/**
 * The body of `dispatch_task.finished` and the test event. Never carries the
 * instructions, a fire URL, a token or a secret.
 */
export interface TaskFinishedPayload {
  event: typeof WEBHOOK_EVENT_TASK_FINISHED | typeof WEBHOOK_EVENT_TEST;
  task_id: string | null;
  status: WebhookTerminalStatus;
  title: string | null;
  summary: string | null;
  pr_url: string | null;
  provider_session_url: string | null;
  target_agent_name: string | null;
  failure_reason: string | null;
  /** ISO 8601. When the result was reported, or when the task was closed. */
  reported_at: string;
  /** The Agent profile that sent the task, when the sender uses profiles. */
  profile_slug: string | null;
  profile_name: string | null;
}

/**
 * The body of `dispatch_task.wake`: the runner reads the instructions with
 * `read_task`. Never carries the instructions, a URL, a token or a secret.
 */
export interface TaskWakePayload {
  event: typeof WEBHOOK_EVENT_TASK_WAKE;
  task_id: string;
  target_id: string;
  /** The target's display name. Left out when it has none. */
  target_name?: string | null;
  /** The runner's Agent profile, when the target wakes one on a shared connection. */
  profile_slug?: string | null;
}

export type WebhookPayload = TaskFinishedPayload | TaskWakePayload;

export function isWebhookEvent(value: unknown): value is WebhookEvent {
  return typeof value === 'string' && (WEBHOOK_EVENTS as readonly string[]).includes(value);
}

/** Builds a finished payload from an allowlist of fields, so nothing else can leak into it. */
export function buildTaskFinishedPayload(input: {
  event?: TaskFinishedPayload['event'];
  taskId: string | null;
  status: WebhookTerminalStatus;
  title?: string | null;
  summary?: string | null;
  prUrl?: string | null;
  providerSessionUrl?: string | null;
  targetAgentName?: string | null;
  failureReason?: string | null;
  reportedAt: Date;
  profileSlug?: string | null;
  profileName?: string | null;
}): TaskFinishedPayload {
  return {
    event: input.event ?? WEBHOOK_EVENT_TASK_FINISHED,
    task_id: input.taskId,
    status: input.status,
    title: input.title ?? null,
    summary: input.summary ?? null,
    pr_url: input.prUrl ?? null,
    provider_session_url: input.providerSessionUrl ?? null,
    target_agent_name: input.targetAgentName ?? null,
    failure_reason: input.failureReason ?? null,
    reported_at: input.reportedAt.toISOString(),
    profile_slug: input.profileSlug ?? null,
    profile_name: input.profileName ?? null,
  };
}

/** The test event. `profile` names the Agent profile whose webhook is being tested. */
export function buildTestPayload(
  now: Date,
  profile?: { slug: string; name: string } | null,
): TaskFinishedPayload {
  return buildTaskFinishedPayload({
    event: WEBHOOK_EVENT_TEST,
    taskId: null,
    status: 'succeeded',
    title: 'Test event',
    summary: 'This is a test event from Unisoul. No task ran.',
    reportedAt: now,
    profileSlug: profile?.slug ?? null,
    profileName: profile?.name ?? null,
  });
}

/** The exact text the signature covers. */
export function signedContent(timestamp: string | number, rawBody: string): string {
  return `${timestamp}.${rawBody}`;
}

type Subtle = typeof globalThis.crypto.subtle;

function subtle(): Subtle {
  const value = (globalThis.crypto as typeof globalThis.crypto | undefined)?.subtle;
  if (!value) {
    throw new Error('Web Crypto (crypto.subtle) is not available in this runtime.');
  }
  return value;
}

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface SignInput {
  secret: string;
  timestamp: string | number;
  rawBody: string;
}

/** The hex HMAC-SHA256 both signature headers carry. */
export async function computeDigest(input: SignInput): Promise<string> {
  const encoder = new TextEncoder();
  const key = await subtle().importKey(
    'raw',
    encoder.encode(input.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await subtle().sign(
    'HMAC',
    key,
    encoder.encode(signedContent(input.timestamp, input.rawBody)),
  );
  return toHex(mac);
}

/** `sha256=<hex>` for the `X-Unisoul-Signature` header. */
export async function sign(input: SignInput): Promise<string> {
  return `${WEBHOOK_SIGNATURE_PREFIX}${await computeDigest(input)}`;
}

/** `t=<timestamp>,v1=<hex>` for the `Unisoul-Signature` header. Only changes the format. */
export function formatStripeSignature(input: {
  timestamp: string | number;
  digest: string;
}): string {
  const hex = input.digest.startsWith(WEBHOOK_SIGNATURE_PREFIX)
    ? input.digest.slice(WEBHOOK_SIGNATURE_PREFIX.length)
    : input.digest;
  return `t=${input.timestamp},v1=${hex}`;
}

/** A new signing secret: `whsec_` and 32 random bytes as base64url. */
export function generateSecret(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${WEBHOOK_SECRET_PREFIX}${encoded}`;
}

/** The headers of one delivery attempt. The delivery id stays the same across retries. */
export async function signedHeaders(input: {
  event: WebhookEvent;
  deliveryId: string;
  secret: string;
  rawBody: string;
  now: Date;
}): Promise<Record<string, string>> {
  // One timestamp and one digest per attempt, shared by both signature headers.
  const timestamp = String(Math.floor(input.now.getTime() / 1000));
  const digest = await computeDigest({ secret: input.secret, timestamp, rawBody: input.rawBody });
  return {
    'Content-Type': 'application/json',
    [WEBHOOK_HEADER_EVENT]: input.event,
    [WEBHOOK_HEADER_DELIVERY]: input.deliveryId,
    [WEBHOOK_HEADER_TIMESTAMP]: timestamp,
    [WEBHOOK_HEADER_SIGNATURE]: `${WEBHOOK_SIGNATURE_PREFIX}${digest}`,
    [WEBHOOK_HEADER_STRIPE_SIGNATURE]: formatStripeSignature({ timestamp, digest }),
  };
}

/** Compares two strings in time that depends only on their length. */
export function timingSafeEqual(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (a.charCodeAt(index) | 0) ^ (b.charCodeAt(index) | 0);
  }
  return diff === 0;
}

/**
 * Remembers the signatures it has accepted for as long as they could still
 * pass the timestamp check, so the same signed request cannot be accepted
 * twice. The key is the timestamp and digest only: the delivery id and event
 * headers are not signed, so they must not be part of it. In-memory and per
 * process: a receiver with several instances should implement `ReplayGuard`
 * over shared storage.
 */
export interface ReplayGuard {
  /** True if this key was not seen before (and records it); false for a replay. */
  checkAndRemember(key: string, expiresAtMs: number, nowMs: number): boolean | Promise<boolean>;
}

export function createMemoryReplayGuard(options: { maxEntries?: number } = {}): ReplayGuard {
  const seen = new Map<string, number>();
  const maxEntries = options.maxEntries ?? 10_000;
  return {
    checkAndRemember(key, expiresAtMs, now) {
      for (const [entry, expiry] of seen) {
        if (expiry <= now) seen.delete(entry);
      }
      if (seen.has(key)) return false;
      if (seen.size >= maxEntries) {
        const oldest = seen.keys().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      seen.set(key, expiresAtMs);
      return true;
    },
  };
}

export type HeaderSource =
  Headers | Record<string, string | string[] | undefined> | { get(name: string): string | null };

function header(headers: HeaderSource, name: string): string | null {
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get(name: string): string | null }).get(name);
  }
  const record = headers as Record<string, string | string[] | undefined>;
  const lower = name.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      const value = record[key];
      return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
    }
  }
  return null;
}

export type VerifyFailure =
  | 'missing_header'
  | 'malformed_signature'
  | 'timestamp_out_of_range'
  | 'signature_mismatch'
  | 'replayed'
  | 'invalid_body';

export type VerifyResult =
  | {
      ok: true;
      event: WebhookEvent;
      deliveryId: string;
      timestamp: number;
      payload: WebhookPayload;
    }
  | { ok: false; reason: VerifyFailure };

export interface VerifyInput {
  /** The signing secret (`whsec_...`). */
  secret: string;
  /** The request body exactly as received. Do not parse and re-serialise it first. */
  rawBody: string;
  headers: HeaderSource;
  /** Allowed clock difference in seconds. Default 300. */
  toleranceSeconds?: number;
  /** Current time, for tests. */
  now?: Date;
  /**
   * Rejects a request whose signature was already accepted. Default: one
   * in-memory guard shared by every `verify` call in this process. Pass
   * `false` only when the receiver deduplicates on its own.
   */
  replayGuard?: ReplayGuard | false;
}

const defaultReplayGuard = createMemoryReplayGuard();

/**
 * Verifies a Unisoul webhook: the signature (constant-time), the timestamp
 * (within `toleranceSeconds` of now, either side) and that the same signed
 * request was not accepted before. Accepts either signature header; when
 * both are present they must agree. Returns the parsed payload on success.
 *
 * The signature covers only the timestamp and the raw body.
 * `X-Unisoul-Event` is checked against the signed body's `event`.
 * `X-Unisoul-Delivery` is not signed: use the returned `deliveryId` only to
 * make handling idempotent after `verify` returns `ok: true`.
 *
 * Throws a `TypeError` when `secret` is empty, which is a configuration error.
 */
export async function verify(input: VerifyInput): Promise<VerifyResult> {
  if (typeof input.secret !== 'string' || !input.secret.trim()) {
    throw new TypeError('verify needs the webhook signing secret (whsec_...), and it is empty.');
  }
  const timestampText = header(input.headers, WEBHOOK_HEADER_TIMESTAMP);
  const plain = header(input.headers, WEBHOOK_HEADER_SIGNATURE);
  const stripe = header(input.headers, WEBHOOK_HEADER_STRIPE_SIGNATURE);
  const event = header(input.headers, WEBHOOK_HEADER_EVENT);
  const deliveryId = header(input.headers, WEBHOOK_HEADER_DELIVERY);
  if (!event || !deliveryId || (!plain && !stripe)) {
    return { ok: false, reason: 'missing_header' };
  }

  let stripeTimestamp: string | null = null;
  let stripeDigest: string | null = null;
  if (stripe) {
    for (const part of stripe.split(',')) {
      const [key, value] = part.trim().split('=', 2);
      if (key === 't' && value) stripeTimestamp = value;
      if (key === 'v1' && value) stripeDigest = value;
    }
    if (!stripeTimestamp || !stripeDigest) return { ok: false, reason: 'malformed_signature' };
  }
  const timestampValue = timestampText ?? stripeTimestamp;
  if (!timestampValue) return { ok: false, reason: 'missing_header' };
  if (stripeTimestamp && timestampText && stripeTimestamp !== timestampText) {
    return { ok: false, reason: 'malformed_signature' };
  }
  if (!/^\d{1,12}$/.test(timestampValue)) return { ok: false, reason: 'malformed_signature' };

  let digest: string | null = null;
  if (plain) {
    if (!plain.startsWith(WEBHOOK_SIGNATURE_PREFIX)) {
      return { ok: false, reason: 'malformed_signature' };
    }
    digest = plain.slice(WEBHOOK_SIGNATURE_PREFIX.length);
  }
  if (digest && stripeDigest && digest !== stripeDigest) {
    return { ok: false, reason: 'malformed_signature' };
  }
  digest = (digest ?? stripeDigest)!.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(digest)) return { ok: false, reason: 'malformed_signature' };

  const timestamp = Number(timestampValue);
  const tolerance = input.toleranceSeconds ?? WEBHOOK_DEFAULT_TOLERANCE_SECONDS;
  const nowMs = (input.now ?? new Date()).getTime();
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - timestamp) > tolerance) {
    return { ok: false, reason: 'timestamp_out_of_range' };
  }

  const expected = await computeDigest({
    secret: input.secret,
    timestamp: timestampValue,
    rawBody: input.rawBody,
  });
  if (!timingSafeEqual(expected, digest)) {
    return { ok: false, reason: 'signature_mismatch' };
  }
  if (!isWebhookEvent(event)) return { ok: false, reason: 'invalid_body' };

  let payload: unknown;
  try {
    payload = JSON.parse(input.rawBody);
  } catch {
    return { ok: false, reason: 'invalid_body' };
  }
  if (!payload || typeof payload !== 'object' || (payload as { event?: unknown }).event !== event) {
    return { ok: false, reason: 'invalid_body' };
  }

  const guard = input.replayGuard === undefined ? defaultReplayGuard : input.replayGuard;
  if (guard) {
    // Each attempt has its own timestamp and signature, so a genuine retry is not a replay.
    // The delivery id is not signed, so it stays out of the key: changing it must not
    // make a captured request look new.
    const expiresAtMs = (timestamp + tolerance) * 1000 + 1000;
    const fresh = await guard.checkAndRemember(`${timestamp}:${digest}`, expiresAtMs, nowMs);
    if (!fresh) return { ok: false, reason: 'replayed' };
  }
  return { ok: true, event, deliveryId, timestamp, payload: payload as WebhookPayload };
}
