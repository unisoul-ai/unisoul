import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FILE_ACCESS_TOKEN_AUDIENCE,
  signFileAccessToken,
  verifyFileAccessToken,
  type FileAccessTokenInput,
} from '../src/index.js';

const secret = 'test-only-signing-secret';
const workspaceId = '11111111-1111-4111-8111-111111111111';
const fileId = '22222222-2222-4222-8222-222222222222';
const other = '33333333-3333-4333-8333-333333333333';
const now = new Date('2026-12-29T00:00:00.900Z');
const seconds = Math.floor(now.getTime() / 1000);
const at = (offset: number) => new Date((seconds + offset) * 1000);

const sign = (input: Partial<FileAccessTokenInput> = {}) =>
  signFileAccessToken({ secret, workspaceId, fileId, now, ...input });

describe('File access tokens', () => {
  it('bind an audience, a workspace, a File and an expiry', () => {
    const { token, expiresAt } = sign();
    expect(token).toMatch(/^v1\.[\w-]+\.[\w-]{43}$/);
    expect(expiresAt).toEqual(at(300));
    const claims = { aud: FILE_ACCESS_TOKEN_AUDIENCE, workspaceId, fileId, exp: seconds + 300 };
    expect(verifyFileAccessToken(token, { secret, now })).toEqual({ ok: true, claims });
    expect(verifyFileAccessToken(token, { secret, now, workspaceId, fileId })).toMatchObject({
      ok: true,
    });
    const bytes = Buffer.from(secret);
    expect(verifyFileAccessToken(token, { secret: bytes, now })).toMatchObject({ ok: true });
  });

  it('expire, after 10 minutes at most', () => {
    const { token } = sign();
    expect(verifyFileAccessToken(token, { secret, now: at(299) })).toMatchObject({ ok: true });
    expect(verifyFileAccessToken(token, { secret, now: at(300) })).toEqual({
      ok: false,
      reason: 'expired',
    });
    expect(sign({ ttlSeconds: 60 }).expiresAt).toEqual(at(60));
    expect(sign({ ttlSeconds: 86_400 }).expiresAt).toEqual(at(600));
    expect(sign({ ttlSeconds: -5 }).expiresAt).toEqual(at(1));
    expect(() => sign({ ttlSeconds: Number.NaN })).toThrow(RangeError);
    expect(() => sign({ now: new Date('x') })).toThrow(RangeError);
    // The real clock is the default on both sides.
    const current = signFileAccessToken({ secret, workspaceId, fileId });
    expect(verifyFileAccessToken(current.token, { secret })).toMatchObject({ ok: true });
  });

  it('are refused for another audience, workspace, File or secret', () => {
    const { token } = sign();
    const reason = (input: object) => {
      const result = verifyFileAccessToken(token, { secret, now, ...input });
      return result.ok ? null : result.reason;
    };
    expect(reason({ audience: 'other' })).toBe('wrong_audience');
    expect(reason({ workspaceId: other })).toBe('wrong_file');
    expect(reason({ fileId: other })).toBe('wrong_file');
    expect(reason({ secret: `${secret}x` })).toBe('bad_signature');
    expect(() => sign({ fileId: 'notes.md' })).toThrow('fileId');
  });

  it('are refused when changed', () => {
    const { token } = sign();
    const [version, claims, signature] = token.split('.') as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify({
        aud: FILE_ACCESS_TOKEN_AUDIENCE,
        workspaceId,
        fileId: other,
        exp: seconds + 300,
      }),
    ).toString('base64url');
    // The server's secret used directly is not the key.
    const underived = createHmac('sha256', secret)
      .update(`${version}.${claims}`)
      .digest('base64url');
    // The last character of 32 bytes has two unused bits, so this spells the same bytes.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const respelled = signature.slice(0, -1) + alphabet[alphabet.indexOf(signature.at(-1)!) + 1]!;
    expect(Buffer.from(respelled, 'base64url')).toEqual(Buffer.from(signature, 'base64url'));
    for (const bad of [
      `${version}.${forged}.${signature}`,
      `${version}.${claims}.${underived}`,
      `${version}.${claims}.${respelled}`,
      `${version}.${claims}.${'A'.repeat(43)}`,
    ]) {
      expect(verifyFileAccessToken(bad, { secret, now })).toEqual({
        ok: false,
        reason: 'bad_signature',
      });
    }
    for (const bad of [
      undefined,
      null,
      7,
      '',
      'v1',
      `${version}.${claims}`,
      `v2.${claims}.${signature}`,
      `${version}.${claims}.${signature.slice(1)}`,
      `${token}.x`,
      `${token}\n`,
      `v1.${'A'.repeat(5_000)}.${signature}`,
    ]) {
      expect(verifyFileAccessToken(bad, { secret, now })).toEqual({
        ok: false,
        reason: 'malformed',
      });
    }
  });

  it('cannot be signed or verified without a secret', () => {
    const { token } = sign();
    for (const missing of ['', '  ', new Uint8Array(), undefined as unknown as string]) {
      expect(() => sign({ secret: missing })).toThrow('signing secret');
      expect(() => verifyFileAccessToken(token, { secret: missing, now })).toThrow(
        'signing secret',
      );
      expect(() => verifyFileAccessToken('bad', { secret: missing })).toThrow('signing secret');
    }
  });
});
