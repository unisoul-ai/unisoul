/**
 * URL rules. A routine token is only ever sent to the pinned Claude Code
 * routine fire URL, and no request follows a redirect, so a token or a
 * signature cannot be moved to another host.
 */
import { WEBHOOK_URL_MAX_LENGTH } from '@unisoul-ai/handoff-protocol';
import type { HandoffProvider } from './types.js';

export const CLAUDE_CODE_ROUTINE_FIRE_PREFIX = 'https://api.anthropic.com/v1/claude_code/routines/';

const CLAUDE_CODE_ROUTINE_FIRE_URL = new RegExp(
  `^${CLAUDE_CODE_ROUTINE_FIRE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}trig_[A-Za-z0-9]+/fire$`,
);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * A URL this machine may POST a signed webhook to: `https://` anywhere, or
 * `http://` only to this machine (localhost, 127.0.0.1, ::1). No credentials
 * in the URL, at most 2,048 characters.
 */
export function isAllowedWebhookUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > WEBHOOK_URL_MAX_LENGTH || /\s/.test(value)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || !url.hostname) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
}

/** Host pinning for a target's fire URL, checked when saved and again before every fire. */
export function isAllowedFireUrl(provider: HandoffProvider, url: string): boolean {
  if (provider === 'claude_code_routine') {
    return CLAUDE_CODE_ROUTINE_FIRE_URL.test(url);
  }
  if (provider === 'signed_webhook') {
    return isAllowedWebhookUrl(url);
  }
  return false;
}

/** An `https://` URL, for a pull request link. */
export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname);
  } catch {
    return false;
  }
}
