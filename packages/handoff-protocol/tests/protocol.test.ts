import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  WEBHOOK_EVENT_TASK_FINISHED,
  WEBHOOK_EVENT_TASK_WAKE,
  WEBHOOK_HEADER_DELIVERY,
  WEBHOOK_HEADER_SIGNATURE,
  WEBHOOK_HEADER_STRIPE_SIGNATURE,
  WEBHOOK_HEADER_TIMESTAMP,
  buildTaskFinishedPayload,
  computeDigest,
  createMemoryReplayGuard,
  generateSecret,
  sign,
  signedHeaders,
  timingSafeEqual,
  verify,
  type TaskWakePayload,
} from '../src/index.js';

const NOW = new Date('2026-12-16T12:00:00Z');
const SECRET = 'whsec_test_only_not_a_real_secret';

async function signedRequest(now = NOW, secret = SECRET) {
  const payload = buildTaskFinishedPayload({
    taskId: '6f1c1e8e-0000-4000-8000-000000000001',
    status: 'succeeded',
    title: 'Fix the build',
    summary: 'Done',
    reportedAt: now,
  });
  const rawBody = JSON.stringify(payload);
  const headers = await signedHeaders({
    event: WEBHOOK_EVENT_TASK_FINISHED,
    deliveryId: 'd-1',
    secret,
    rawBody,
    now,
  });
  return { rawBody, headers, payload };
}

describe('signing', () => {
  it('signs HMAC-SHA256 over "<timestamp>.<body>" (matches node:crypto)', async () => {
    const expected = createHmac('sha256', SECRET).update('1700000000.{"a":1}').digest('hex');
    expect(await computeDigest({ secret: SECRET, timestamp: 1700000000, rawBody: '{"a":1}' })).toBe(
      expected,
    );
    expect(await sign({ secret: SECRET, timestamp: '1700000000', rawBody: '{"a":1}' })).toBe(
      `sha256=${expected}`,
    );
  });

  it('sends both header forms with one timestamp and digest', async () => {
    const { headers } = await signedRequest();
    const timestamp = headers[WEBHOOK_HEADER_TIMESTAMP]!;
    const hex = headers[WEBHOOK_HEADER_SIGNATURE]!.slice('sha256='.length);
    expect(timestamp).toBe(String(NOW.getTime() / 1000));
    expect(headers[WEBHOOK_HEADER_STRIPE_SIGNATURE]).toBe(`t=${timestamp},v1=${hex}`);
  });

  it('generates whsec_ secrets', () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(generateSecret()).not.toBe(secret);
  });

  it('compares in constant time and still gets the answer right', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
  });
});

describe('verify', () => {
  it('accepts a genuine request and returns the payload', async () => {
    const { rawBody, headers, payload } = await signedRequest();
    const result = await verify({ secret: SECRET, rawBody, headers, now: NOW, replayGuard: false });
    expect(result).toMatchObject({
      ok: true,
      event: WEBHOOK_EVENT_TASK_FINISHED,
      deliveryId: 'd-1',
    });
    expect(result.ok && result.payload).toEqual(payload);
  });

  it('reads headers from a Headers object, case-insensitively', async () => {
    const { rawBody, headers } = await signedRequest();
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    expect(
      (
        await verify({
          secret: SECRET,
          rawBody,
          headers: new Headers(headers),
          now: NOW,
          replayGuard: false,
        })
      ).ok,
    ).toBe(true);
    expect(
      (await verify({ secret: SECRET, rawBody, headers: lower, now: NOW, replayGuard: false })).ok,
    ).toBe(true);
  });

  it('accepts the Stripe-style header on its own', async () => {
    const { rawBody, headers } = await signedRequest();
    const only = { ...headers };
    delete only[WEBHOOK_HEADER_SIGNATURE];
    delete only[WEBHOOK_HEADER_TIMESTAMP];
    expect(
      (await verify({ secret: SECRET, rawBody, headers: only, now: NOW, replayGuard: false })).ok,
    ).toBe(true);
  });

  it('rejects a tampered body', async () => {
    const { rawBody, headers } = await signedRequest();
    const tampered = rawBody.replace('"succeeded"', '"failed"');
    expect(
      await verify({ secret: SECRET, rawBody: tampered, headers, now: NOW, replayGuard: false }),
    ).toEqual({
      ok: false,
      reason: 'signature_mismatch',
    });
  });

  it('rejects a tampered timestamp, a wrong secret and a tampered signature', async () => {
    const { rawBody, headers } = await signedRequest();
    const shifted = String(Number(headers[WEBHOOK_HEADER_TIMESTAMP]) + 1);
    const plainOnly = { ...headers };
    delete plainOnly[WEBHOOK_HEADER_STRIPE_SIGNATURE];
    expect(
      await verify({
        secret: SECRET,
        rawBody,
        headers: { ...plainOnly, [WEBHOOK_HEADER_TIMESTAMP]: shifted },
        now: NOW,
        replayGuard: false,
      }),
    ).toEqual({ ok: false, reason: 'signature_mismatch' });
    expect(
      await verify({ secret: 'whsec_other', rawBody, headers, now: NOW, replayGuard: false }),
    ).toEqual({
      ok: false,
      reason: 'signature_mismatch',
    });
    const flipped = headers[WEBHOOK_HEADER_SIGNATURE]!.replace(/.$/, (c) =>
      c === '0' ? '1' : '0',
    );
    expect(
      await verify({
        secret: SECRET,
        rawBody,
        headers: { ...plainOnly, [WEBHOOK_HEADER_SIGNATURE]: flipped },
        now: NOW,
        replayGuard: false,
      }),
    ).toEqual({ ok: false, reason: 'signature_mismatch' });
  });

  it('rejects headers that disagree, are malformed or missing', async () => {
    const { rawBody, headers } = await signedRequest();
    expect(
      await verify({
        secret: SECRET,
        rawBody,
        headers: { ...headers, [WEBHOOK_HEADER_STRIPE_SIGNATURE]: `t=1,v1=${'0'.repeat(64)}` },
        now: NOW,
        replayGuard: false,
      }),
    ).toEqual({ ok: false, reason: 'malformed_signature' });
    expect(
      await verify({
        secret: SECRET,
        rawBody,
        headers: { ...headers, [WEBHOOK_HEADER_SIGNATURE]: 'md5=abc' },
        now: NOW,
        replayGuard: false,
      }),
    ).toEqual({ ok: false, reason: 'malformed_signature' });
    expect(await verify({ secret: SECRET, rawBody, headers: {}, now: NOW })).toEqual({
      ok: false,
      reason: 'missing_header',
    });
  });

  it('enforces the timestamp tolerance on both sides', async () => {
    const { rawBody, headers } = await signedRequest();
    const late = new Date(NOW.getTime() + 301_000);
    const early = new Date(NOW.getTime() - 301_000);
    for (const now of [late, early]) {
      expect(await verify({ secret: SECRET, rawBody, headers, now, replayGuard: false })).toEqual({
        ok: false,
        reason: 'timestamp_out_of_range',
      });
    }
    expect(
      (
        await verify({
          secret: SECRET,
          rawBody,
          headers,
          now: late,
          toleranceSeconds: 600,
          replayGuard: false,
        })
      ).ok,
    ).toBe(true);
  });

  it('rejects a replay of the same signed request', async () => {
    const guard = createMemoryReplayGuard();
    const { rawBody, headers } = await signedRequest();
    expect(
      (await verify({ secret: SECRET, rawBody, headers, now: NOW, replayGuard: guard })).ok,
    ).toBe(true);
    expect(
      await verify({ secret: SECRET, rawBody, headers, now: NOW, replayGuard: guard }),
    ).toEqual({
      ok: false,
      reason: 'replayed',
    });
    // A genuine retry is a new attempt with a new timestamp and signature.
    const retry = await signedRequest(new Date(NOW.getTime() + 10_000));
    expect(
      (
        await verify({
          secret: SECRET,
          rawBody: retry.rawBody,
          headers: retry.headers,
          now: new Date(NOW.getTime() + 10_000),
          replayGuard: guard,
        })
      ).ok,
    ).toBe(true);
  });

  it('rejects a replay that only changes the unsigned delivery id', async () => {
    const { rawBody, headers } = await signedRequest();
    const variants: Record<string, Record<string, string>> = {
      both: { ...headers },
      plain: Object.fromEntries(
        Object.entries(headers).filter(([key]) => key !== WEBHOOK_HEADER_STRIPE_SIGNATURE),
      ),
      stripe: Object.fromEntries(
        Object.entries(headers).filter(
          ([key]) => key !== WEBHOOK_HEADER_SIGNATURE && key !== WEBHOOK_HEADER_TIMESTAMP,
        ),
      ),
    };
    for (const [name, original] of Object.entries(variants)) {
      const guard = createMemoryReplayGuard();
      expect(
        (await verify({ secret: SECRET, rawBody, headers: original, now: NOW, replayGuard: guard }))
          .ok,
        name,
      ).toBe(true);
      for (const deliveryId of ['d-2', 'd-attacker']) {
        const replay = { ...original, [WEBHOOK_HEADER_DELIVERY]: deliveryId };
        expect(
          await verify({ secret: SECRET, rawBody, headers: replay, now: NOW, replayGuard: guard }),
          `${name} ${deliveryId}`,
        ).toEqual({ ok: false, reason: 'replayed' });
      }
    }
  });

  it('throws a clear error when the signing secret is empty', async () => {
    const { rawBody, headers } = await signedRequest();
    for (const secret of ['', '   ']) {
      await expect(
        verify({ secret, rawBody, headers, now: NOW, replayGuard: false }),
      ).rejects.toThrow(TypeError);
    }
  });

  it('uses a process-wide replay guard by default', async () => {
    const { rawBody, headers } = await signedRequest(new Date(NOW.getTime() + 1_000));
    const now = new Date(NOW.getTime() + 1_000);
    expect((await verify({ secret: SECRET, rawBody, headers, now })).ok).toBe(true);
    expect((await verify({ secret: SECRET, rawBody, headers, now })).ok).toBe(false);
  });

  it('forgets accepted signatures once they could no longer pass the timestamp check', async () => {
    const guard = createMemoryReplayGuard();
    expect(guard.checkAndRemember('a', 2_000, 1_000)).toBe(true);
    expect(guard.checkAndRemember('a', 2_000, 1_500)).toBe(false);
    expect(guard.checkAndRemember('a', 4_000, 3_000)).toBe(true);
  });
});

describe('dispatch_task.wake', () => {
  const minimal: TaskWakePayload = {
    event: WEBHOOK_EVENT_TASK_WAKE,
    task_id: '6f1c1e8e-0000-4000-8000-000000000001',
    target_id: 'target-1',
  };
  it.each<[string, TaskWakePayload]>([
    ['minimal', minimal],
    ['with routing metadata', { ...minimal, target_name: 'Cody', profile_slug: 'cody' }],
    ['with null metadata', { ...minimal, target_name: null, profile_slug: null }],
  ])('verifies a %s payload', async (_name, payload) => {
    const rawBody = JSON.stringify(payload);
    const headers = await signedHeaders({
      event: WEBHOOK_EVENT_TASK_WAKE,
      deliveryId: 'd-wake',
      secret: SECRET,
      rawBody,
      now: NOW,
    });
    expect(
      await verify({ secret: SECRET, rawBody, headers, now: NOW, replayGuard: false }),
    ).toMatchObject({ ok: true, event: WEBHOOK_EVENT_TASK_WAKE, payload });
  });
});
