import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEFAULT_DIRECTORY_URL } from '@unisoul-ai/directory-client';
import { HANDOFF_DB_FILE, HANDOFF_SECRETS_DIR } from '@unisoul-ai/handoff';
import { MEMORY_DB_FILE } from '@unisoul-ai/memory';

export interface LocalMcpConfig {
  /** Library root. `UNISOUL_HOME`, or `~/.unisoul`. */
  home: string;
  directory: DirectoryConfig;
  /** Memory database file. `UNISOUL_MEMORY_DB`, or `memory.db` inside `home`. */
  memoryDb?: string;
  /**
   * Web origin memory records and sprints link to (`url` in responses).
   * `UNISOUL_MEMORY_WEB_URL`; unset means responses carry no url.
   */
  memoryWebBaseUrl?: string;
  /** Handoff database file. `UNISOUL_HANDOFF_DB`, or `handoff.db` inside `home`. */
  handoffDb?: string;
  /** Routine tokens and webhook secrets. `handoff-secrets` inside `home`. */
  handoffSecretsDir?: string;
  /** This server's Agent name for handoff grants. `UNISOUL_AGENT_ID`, else the host's `clientInfo.name`. */
  agentId?: string;
}

/** `none` is no longer produced by `resolveConfig`; kept for callers that build a config. */
export type DirectoryConfig =
  { mode: 'none' } | { mode: 'fixtures' } | { mode: 'live'; baseUrl: string };

export type Env = Record<string, string | undefined>;

function expandHome(value: string, home: string): string {
  if (value === '~') {
    return home;
  }
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return join(home, value.slice(2));
  }
  return value;
}

/**
 * Read the server settings from environment variables.
 *
 * - `UNISOUL_HOME`: library root. Defaults to `~/.unisoul`. A leading `~` is expanded,
 *   because MCP host config files do not go through a shell.
 * - `UNISOUL_DIRECTORY_FIXTURES=1`: answer directory tools from the bundled fixtures (offline).
 * - `UNISOUL_DIRECTORY_URL`: origin of a live directory. Defaults to the hosted directory,
 *   `DEFAULT_DIRECTORY_URL` from `@unisoul-ai/directory-client`.
 *
 * - `UNISOUL_MEMORY_DB`: memory database file. Defaults to `memory.db` inside the library root.
 * - `UNISOUL_MEMORY_WEB_URL`: web origin for memory `url` links (for example a self-hosted
 *   Unisoul web app). Unset: no links.
 *
 * - `UNISOUL_HANDOFF_DB`: handoff database file. Defaults to `handoff.db` inside the library root.
 * - `UNISOUL_AGENT_ID`: the Agent name handoff grants and runner checks use. Defaults to the
 *   host's `clientInfo.name` from `initialize`.
 *
 * Directory tools only call the network when an Agent uses them. The memory database is
 * only opened when an Agent first uses a memory tool.
 */
export function resolveConfig(env: Env, options: { homedir?: string } = {}): LocalMcpConfig {
  const userHome = options.homedir ?? homedir();
  const rawHome = env.UNISOUL_HOME?.trim();
  const home = resolve(rawHome ? expandHome(rawHome, userHome) : join(userHome, '.unisoul'));
  const baseUrl = env.UNISOUL_DIRECTORY_URL?.trim() || DEFAULT_DIRECTORY_URL;
  const directory: DirectoryConfig =
    env.UNISOUL_DIRECTORY_FIXTURES === '1' ? { mode: 'fixtures' } : { mode: 'live', baseUrl };
  const rawMemoryDb = env.UNISOUL_MEMORY_DB?.trim();
  const memoryDb = rawMemoryDb
    ? resolve(expandHome(rawMemoryDb, userHome))
    : join(home, MEMORY_DB_FILE);
  const rawHandoffDb = env.UNISOUL_HANDOFF_DB?.trim();
  const handoffDb = rawHandoffDb
    ? resolve(expandHome(rawHandoffDb, userHome))
    : join(home, HANDOFF_DB_FILE);
  const agentId = env.UNISOUL_AGENT_ID?.trim() || undefined;
  const memoryWebBaseUrl = env.UNISOUL_MEMORY_WEB_URL?.trim() || undefined;
  return {
    home,
    directory,
    memoryDb,
    ...(memoryWebBaseUrl ? { memoryWebBaseUrl } : {}),
    handoffDb,
    handoffSecretsDir: join(home, HANDOFF_SECRETS_DIR),
    ...(agentId ? { agentId } : {}),
  };
}
