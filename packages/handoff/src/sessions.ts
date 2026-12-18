/**
 * Provider session ids. A Claude Code cloud session can be named `session_…`
 * in the routine fire response and `cse_…` in the session itself, so ids are
 * compared on what follows the prefix.
 */

export const PROVIDER_SESSION_ID_PREFIXES = ['cse_', 'session_'] as const;

const PROVIDER_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

/**
 * The session id without a known `cse_` / `session_` prefix (case
 * sensitive). Null for anything that is not a bounded `[A-Za-z0-9_-]` id, or
 * that is only a prefix.
 */
export function normalizeProviderSessionId(value: unknown): string | null {
  if (typeof value !== 'string' || !PROVIDER_SESSION_ID_PATTERN.test(value)) return null;
  for (const prefix of PROVIDER_SESSION_ID_PREFIXES) {
    if (value.startsWith(prefix)) {
      const rest = value.slice(prefix.length);
      return rest.length > 0 ? rest : null;
    }
  }
  return value;
}

/**
 * Every stored form that names the same session: `cse_<rest>`,
 * `session_<rest>` and, for an id given without a prefix, the bare id. Empty
 * for an invalid id.
 */
export function providerSessionIdVariants(value: unknown): string[] {
  const rest = normalizeProviderSessionId(value);
  if (!rest) return [];
  const variants: string[] = PROVIDER_SESSION_ID_PREFIXES.map((prefix) => `${prefix}${rest}`);
  if (value === rest) variants.unshift(rest);
  return variants;
}

/** Whether a task's stored session id or session URL names one of these variants. */
export function matchesProviderSession(
  task: { providerSessionId: string | null; providerSessionUrl: string | null },
  variants: readonly string[],
): boolean {
  if (task.providerSessionId !== null) return variants.includes(task.providerSessionId);
  const url = task.providerSessionUrl;
  return url !== null && variants.some((variant) => url.endsWith(`/${variant}`));
}
