/**
 * Short-lived tokens that let their holder read one File. A host puts one in a
 * download URL so an Agent or a media player can fetch the bytes without the
 * person's session. A token is a credential until it expires: never log it, or
 * a URL that has it.
 *
 * Format: `v1.<claims>.<signature>`, both base64url. The signature is
 * HMAC-SHA256 with a key derived from the server's secret for this use only.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { normalizeMemoryId } from './validate.js';

export const FILE_ACCESS_TOKEN_AUDIENCE = 'unisoul-file-access';

export const FILE_ACCESS_TOKEN_LIMITS = {
  ttlSecondsDefault: 300,
  ttlSecondsMax: 600,
} as const;

const VERSION = 'v1';
/** Far above any real token, so a huge one is refused before any work. */
const TOKEN_LENGTH_MAX = 2_048;

export interface FileAccessClaims {
  /** Who the token is for. */
  aud: string;
  workspaceId: string;
  fileId: string;
  /** Unix seconds. The token is refused from this second on. */
  exp: number;
}

export interface FileAccessTokenInput {
  /** The server's secret. Signing fails without one. */
  secret: string | Uint8Array;
  workspaceId: string;
  fileId: string;
  /** Default `unisoul-file-access`. */
  audience?: string;
  /** Default 300. Kept between 1 and 600. */
  ttlSeconds?: number;
  /** Default: the current time. */
  now?: Date;
}

export interface FileAccessToken {
  token: string;
  expiresAt: Date;
}

export interface FileAccessVerifyInput {
  /** The server's secret. Verifying fails without one. */
  secret: string | Uint8Array;
  /** Default `unisoul-file-access`. */
  audience?: string;
  /** When the request names a workspace or a File, the token must be for it. */
  workspaceId?: string;
  fileId?: string;
  /** Default: the current time. */
  now?: Date;
}

export type FileAccessVerifyFailure =
  'malformed' | 'bad_signature' | 'wrong_audience' | 'wrong_file' | 'expired';

export type FileAccessVerifyResult =
  { ok: true; claims: FileAccessClaims } | { ok: false; reason: FileAccessVerifyFailure };

function signingKey(secret: string | Uint8Array): Uint8Array {
  const missing =
    typeof secret === 'string'
      ? secret.trim() === ''
      : !(secret instanceof Uint8Array) || secret.length === 0;
  if (missing) throw new Error('File access tokens need a signing secret.');
  return new Uint8Array(hkdfSync('sha256', secret, '', `unisoul/file-access-token/${VERSION}`, 32));
}

function signature(secret: string | Uint8Array, signed: string): string {
  return createHmac('sha256', signingKey(secret)).update(signed).digest('base64url');
}

function unixSeconds(now: Date = new Date()): number {
  const seconds = Math.floor(now.getTime() / 1000);
  if (!Number.isFinite(seconds)) throw new RangeError('now must be a valid date.');
  return seconds;
}

/** Sign a token for one File. Check that the caller may read the File first. */
export function signFileAccessToken(input: FileAccessTokenInput): FileAccessToken {
  const { ttlSecondsDefault, ttlSecondsMax } = FILE_ACCESS_TOKEN_LIMITS;
  const ttl = input.ttlSeconds ?? ttlSecondsDefault;
  if (!Number.isFinite(ttl)) throw new RangeError('ttlSeconds must be a number.');
  const exp = unixSeconds(input.now) + Math.min(Math.max(Math.floor(ttl), 1), ttlSecondsMax);
  const claims: FileAccessClaims = {
    aud: input.audience ?? FILE_ACCESS_TOKEN_AUDIENCE,
    workspaceId: normalizeMemoryId(input.workspaceId, 'workspaceId'),
    fileId: normalizeMemoryId(input.fileId, 'fileId'),
    exp,
  };
  const signed = `${VERSION}.${Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')}`;
  return {
    token: `${signed}.${signature(input.secret, signed)}`,
    expiresAt: new Date(exp * 1000),
  };
}

function readClaims(encoded: string): FileAccessClaims | null {
  try {
    const value = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as FileAccessClaims | null;
    return typeof value?.aud === 'string' &&
      typeof value.workspaceId === 'string' &&
      typeof value.fileId === 'string' &&
      Number.isSafeInteger(value.exp)
      ? { aud: value.aud, workspaceId: value.workspaceId, fileId: value.fileId, exp: value.exp }
      : null;
  } catch {
    return null;
  }
}

/**
 * Check a token. A bad one returns why, for the server's own use; tell the
 * client only that access was refused. Serve the File in `claims` and no other,
 * and refuse it if it was archived since.
 */
export function verifyFileAccessToken(
  token: unknown,
  input: FileAccessVerifyInput,
): FileAccessVerifyResult {
  const refuse = (reason: FileAccessVerifyFailure): FileAccessVerifyResult => ({
    ok: false,
    reason,
  });
  // First, so a server without a secret fails loudly on every token, bad ones included.
  signingKey(input.secret);
  if (typeof token !== 'string' || token.length > TOKEN_LENGTH_MAX) return refuse('malformed');
  const match = /^(v1\.([A-Za-z0-9_-]+))\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return refuse('malformed');
  const [, signed, encoded, given] = match as unknown as [string, string, string, string];
  // Compared as text, so a second spelling of the same signature bytes is refused too.
  const expected = signature(input.secret, signed);
  if (!timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return refuse('bad_signature');
  const claims = readClaims(encoded);
  if (!claims) return refuse('malformed');
  if (claims.aud !== (input.audience ?? FILE_ACCESS_TOKEN_AUDIENCE)) {
    return refuse('wrong_audience');
  }
  if (
    (input.workspaceId !== undefined && input.workspaceId.toLowerCase() !== claims.workspaceId) ||
    (input.fileId !== undefined && input.fileId.toLowerCase() !== claims.fileId)
  ) {
    return refuse('wrong_file');
  }
  if (unixSeconds(input.now) >= claims.exp) return refuse('expired');
  return { ok: true, claims };
}
