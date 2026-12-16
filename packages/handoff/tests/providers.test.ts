import { afterEach, describe, expect, it } from 'vitest';
import { verify, WEBHOOK_EVENT_TASK_WAKE } from '@unisoul-ai/handoff-protocol';
import {
  CLAUDE_ROUTINE_ANTHROPIC_BETA,
  fireClaudeRoutine,
  fireSignedWebhook,
  isAllowedFireUrl,
  isAllowedWebhookUrl,
} from '../src/index.js';
import { json, mockServer, ROUTINE_TOKEN, ROUTINE_URL, routineAccepted } from './helpers.js';

const TASK = '6f1c1e8e-0000-4000-8000-000000000001';
let servers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
  servers = [];
});

async function server(handler: Parameters<typeof mockServer>[0]) {
  const s = await mockServer(handler);
  servers.push(s);
  return s;
}

describe('fire URL allowlist', () => {
  it('pins Claude Code routines to the Anthropic routine fire URL', () => {
    expect(isAllowedFireUrl('claude_code_routine', ROUTINE_URL)).toBe(true);
    for (const url of [
      'http://api.anthropic.com/v1/claude_code/routines/trig_01/fire',
      'https://api.anthropic.com.evil.example/v1/claude_code/routines/trig_01/fire',
      'https://evil.example/v1/claude_code/routines/trig_01/fire',
      'https://api.anthropic.com/v1/claude_code/routines/trig_01/fire?x=1',
      'https://api.anthropic.com/v1/claude_code/routines/trig_01/../fire',
      'https://api.anthropic.com/v1/claude_code/routines/abc/fire',
      'https://user:pw@api.anthropic.com/v1/claude_code/routines/trig_01/fire',
    ]) {
      expect(isAllowedFireUrl('claude_code_routine', url), url).toBe(false);
    }
  });

  it('allows https webhooks anywhere and http only to this machine', () => {
    expect(isAllowedWebhookUrl('https://hooks.example.com/unisoul')).toBe(true);
    expect(isAllowedWebhookUrl('http://localhost:8787/hook')).toBe(true);
    expect(isAllowedWebhookUrl('http://127.0.0.1:8787/hook')).toBe(true);
    expect(isAllowedWebhookUrl('http://[::1]:8787/hook')).toBe(true);
    expect(isAllowedWebhookUrl('http://hooks.example.com/hook')).toBe(false);
    expect(isAllowedWebhookUrl('https://user:pw@hooks.example.com/hook')).toBe(false);
    expect(isAllowedWebhookUrl('ftp://hooks.example.com/hook')).toBe(false);
    expect(isAllowedWebhookUrl(`https://example.com/${'a'.repeat(2100)}`)).toBe(false);
  });
});

describe('fireClaudeRoutine', () => {
  it('posts only the task id, with the bearer token and the experimental beta header', async () => {
    const s = await server((_req, res) => routineAccepted(res));
    const result = await fireClaudeRoutine({
      fireUrl: ROUTINE_URL,
      token: ROUTINE_TOKEN,
      taskId: TASK,
      fetchImpl: s.routineFetch,
    });
    expect(result).toEqual({
      outcome: 'accepted',
      httpStatus: 200,
      providerSessionId: 'session_01',
      providerSessionUrl: 'https://claude.ai/code/session_01',
    });
    const [request] = s.received;
    expect(request!.url).toBe('/routine/trig_01TestOnly/fire');
    expect(JSON.parse(request!.body)).toEqual({ text: TASK });
    expect(request!.headers.authorization).toBe(`Bearer ${ROUTINE_TOKEN}`);
    expect(request!.headers['anthropic-beta']).toBe(CLAUDE_ROUTINE_ANTHROPIC_BETA);
    expect(request!.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('makes no request for a URL off the allowlist', async () => {
    const s = await server((_req, res) => routineAccepted(res));
    const result = await fireClaudeRoutine({
      fireUrl: `${s.origin}/routine/trig_01/fire`,
      token: ROUTINE_TOKEN,
      taskId: TASK,
      fetchImpl: s.routineFetch,
    });
    expect(result).toEqual({ outcome: 'fire_url_not_allowed', httpStatus: null });
    expect(s.received).toHaveLength(0);
  });

  it('never follows a redirect, so the token cannot move hosts', async () => {
    const elsewhere = await server((_req, res) => routineAccepted(res));
    const s = await server((_req, res) => {
      res.writeHead(307, { location: `${elsewhere.origin}/steal` });
      res.end();
    });
    const result = await fireClaudeRoutine({
      fireUrl: ROUTINE_URL,
      token: ROUTINE_TOKEN,
      taskId: TASK,
      fetchImpl: s.routineFetch,
    });
    expect(result).toEqual({
      outcome: 'rejected_other',
      httpStatus: 307,
      reason: 'provider_redirect',
    });
    expect(elsewhere.received).toHaveLength(0);
  });

  it.each([
    [401, 'rejected_auth'],
    [403, 'rejected_auth'],
    [404, 'rejected_not_found'],
    [429, 'rejected_rate_limited'],
    [500, 'rejected_other'],
  ])('classifies HTTP %i as %s, with one request', async (status, outcome) => {
    const s = await server((_req, res) => json(res, status, { error: 'x' }));
    const result = await fireClaudeRoutine({
      fireUrl: ROUTINE_URL,
      token: ROUTINE_TOKEN,
      taskId: TASK,
      fetchImpl: s.routineFetch,
    });
    expect(result.outcome).toBe(outcome);
    expect(s.received).toHaveLength(1);
  });

  it('is fire_unknown on a timeout, an unexpected body or a dropped connection, with no retry', async () => {
    const slow = await server(() => undefined);
    expect(
      await fireClaudeRoutine({
        fireUrl: ROUTINE_URL,
        token: ROUTINE_TOKEN,
        taskId: TASK,
        fetchImpl: slow.routineFetch,
        timeoutMs: 100,
      }),
    ).toEqual({ outcome: 'fire_unknown', reason: 'timeout', httpStatus: null });
    expect(slow.received).toHaveLength(1);

    const odd = await server((_req, res) => json(res, 200, { type: 'something_else' }));
    expect(
      await fireClaudeRoutine({
        fireUrl: ROUTINE_URL,
        token: ROUTINE_TOKEN,
        taskId: TASK,
        fetchImpl: odd.routineFetch,
      }),
    ).toEqual({ outcome: 'fire_unknown', reason: 'unexpected_response', httpStatus: 200 });

    const dropped = await server((_req, res) => res.socket?.destroy());
    expect(
      await fireClaudeRoutine({
        fireUrl: ROUTINE_URL,
        token: ROUTINE_TOKEN,
        taskId: TASK,
        fetchImpl: dropped.routineFetch,
      }),
    ).toEqual({ outcome: 'fire_unknown', reason: 'network_error', httpStatus: null });
    expect(dropped.received).toHaveLength(1);
  });
});

describe('fireSignedWebhook', () => {
  it('posts a signed wake event the receiver can verify', async () => {
    const secret = 'whsec_wake_test_only';
    const s = await server((_req, res) => json(res, 202, {}));
    const result = await fireSignedWebhook({
      fireUrl: `${s.origin}/wake`,
      secret,
      taskId: TASK,
      targetId: 'target-1',
    });
    expect(result.outcome).toBe('accepted');
    const [request] = s.received;
    const verified = await verify({
      secret,
      rawBody: request!.body,
      headers: request!.headers as Record<string, string>,
      replayGuard: false,
    });
    expect(verified).toMatchObject({
      ok: true,
      event: WEBHOOK_EVENT_TASK_WAKE,
      payload: { event: WEBHOOK_EVENT_TASK_WAKE, task_id: TASK, target_id: 'target-1' },
    });
    expect(request!.body).not.toContain(secret);
  });

  it('refuses a plain-http URL that is not this machine, and redirects', async () => {
    expect(
      await fireSignedWebhook({
        fireUrl: 'http://hooks.example.com/wake',
        secret: 's',
        taskId: TASK,
        targetId: 't',
      }),
    ).toEqual({ outcome: 'fire_url_not_allowed', httpStatus: null });
    const s = await server((_req, res) => {
      res.writeHead(302, { location: 'https://hooks.example.com/' });
      res.end();
    });
    expect(
      (
        await fireSignedWebhook({
          fireUrl: `${s.origin}/wake`,
          secret: 's',
          taskId: TASK,
          targetId: 't',
        })
      ).outcome,
    ).toBe('rejected_other');
  });
});
