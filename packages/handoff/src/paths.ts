import { homedir } from 'node:os';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';

/** The database file name inside the Unisoul home folder. */
export const HANDOFF_DB_FILE = 'handoff.db';
/** The folder of routine tokens and webhook signing secrets inside the Unisoul home folder. */
export const HANDOFF_SECRETS_DIR = 'handoff-secrets';

type Env = Record<string, string | undefined>;

function expand(value: string, userHome: string): string {
  if (value === '~') return userHome;
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(userHome, value.slice(2));
  return value;
}

/** `$UNISOUL_HOME`, else `~/.unisoul`. A leading `~` is expanded. */
export function unisoulHome(env: Env = process.env, options: { homedir?: string } = {}): string {
  const userHome = options.homedir ?? homedir();
  const home = env.UNISOUL_HOME?.trim();
  return resolve(home ? expand(home, userHome) : join(userHome, '.unisoul'));
}

/** `$UNISOUL_HANDOFF_DB`, else `handoff.db` inside the Unisoul home folder. */
export function defaultHandoffDbPath(
  env: Env = process.env,
  options: { homedir?: string } = {},
): string {
  const explicit = env.UNISOUL_HANDOFF_DB?.trim();
  if (explicit) return resolve(expand(explicit, options.homedir ?? homedir()));
  return join(unisoulHome(env, options), HANDOFF_DB_FILE);
}

/** `handoff-secrets` inside the Unisoul home folder. */
export function defaultSecretsDir(
  env: Env = process.env,
  options: { homedir?: string } = {},
): string {
  return join(unisoulHome(env, options), HANDOFF_SECRETS_DIR);
}

/** True when `path` is inside the Unisoul home folder (default or `$UNISOUL_HOME`). */
export function isUnderUnisoulHome(
  path: string,
  env: Env = process.env,
  options: { homedir?: string } = {},
): boolean {
  const rel = relative(unisoulHome(env, options), resolve(path));
  // `..name` is a file inside the home; only `..` itself or `../...` is outside.
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
