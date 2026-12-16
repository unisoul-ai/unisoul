import type { FetchLike } from './providers/types.js';
import { defaultHandoffDbPath, defaultSecretsDir, isUnderUnisoulHome } from './paths.js';
import { FileSecretStore } from './secrets.js';
import { HandoffService } from './service.js';
import { SqliteHandoffStore } from './sqlite.js';

/**
 * The local setup in one call: SQLite at `handoff.db` and secret files in
 * `handoff-secrets/`, both inside `$UNISOUL_HOME` or `~/.unisoul`.
 * `UNISOUL_HANDOFF_DB` moves the database.
 */
export function openLocalHandoff(
  options: {
    env?: Record<string, string | undefined>;
    dbPath?: string;
    secretsDir?: string;
    fetchImpl?: FetchLike;
    log?: (line: string) => void;
  } = {},
): HandoffService {
  const env = options.env ?? process.env;
  const path = options.dbPath ?? defaultHandoffDbPath(env);
  const store = new SqliteHandoffStore({ path, privateFiles: isUnderUnisoulHome(path, env) });
  const secrets = new FileSecretStore({ dir: options.secretsDir ?? defaultSecretsDir(env) });
  return new HandoffService({
    store,
    secrets,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
}
