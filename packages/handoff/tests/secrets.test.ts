import { mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FileSecretStore,
  SqliteHandoffStore,
  defaultHandoffDbPath,
  defaultSecretsDir,
  isUnderUnisoulHome,
  openLocalHandoff,
  redactSecrets,
} from '../src/index.js';
import { ROUTINE_TOKEN, ROUTINE_URL, tempDir } from './helpers.js';

const posix = process.platform !== 'win32';
const mode = (path: string) => statSync(path).mode & 0o777;

describe('paths', () => {
  it('defaults to ~/.unisoul and honours UNISOUL_HOME and UNISOUL_HANDOFF_DB', () => {
    expect(defaultHandoffDbPath({}, { homedir: '/home/a' })).toBe('/home/a/.unisoul/handoff.db');
    expect(defaultSecretsDir({ UNISOUL_HOME: '~/u' }, { homedir: '/home/a' })).toBe(
      '/home/a/u/handoff-secrets',
    );
    expect(defaultHandoffDbPath({ UNISOUL_HANDOFF_DB: '/tmp/x.db' })).toBe('/tmp/x.db');
  });

  it('treats a file named ..something as inside the home, and .. as outside', () => {
    const env = { UNISOUL_HOME: '/srv/u' };
    expect(isUnderUnisoulHome('/srv/u/..handoff.db', env)).toBe(true);
    expect(isUnderUnisoulHome('/srv/u/handoff.db', env)).toBe(true);
    expect(isUnderUnisoulHome('/srv/u/../handoff.db', env)).toBe(false);
    expect(isUnderUnisoulHome('/srv/u', env)).toBe(false);
  });
});

describe.skipIf(!posix)('secret files', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('writes the folder 0700 and each secret 0600, and never puts the secret in a file name', async () => {
    const dir = join(tempDir(), 'handoff-secrets');
    const secrets = new FileSecretStore({ dir });
    await secrets.setTargetToken('target-1', ROUTINE_TOKEN);
    await secrets.setWebhookSecret('Claude Code / main', 'whsec_file_test');
    expect(mode(dir)).toBe(0o700);
    const files = readdirSync(dir);
    expect(files).toHaveLength(2);
    for (const file of files) {
      expect(mode(join(dir, file))).toBe(0o600);
      expect(file).not.toContain(ROUTINE_TOKEN);
    }
    expect(await secrets.getTargetToken('target-1')).toBe(ROUTINE_TOKEN);
    expect(await secrets.getWebhookSecret('Claude Code / main')).toBe('whsec_file_test');
    await secrets.deleteTargetToken('target-1');
    expect(await secrets.getTargetToken('target-1')).toBeUndefined();
  });

  it('tightens an existing folder', async () => {
    const dir = join(tempDir(), 'loose');
    mkdirSync(dir, { mode: 0o755 });
    await new FileSecretStore({ dir }).setTargetToken('t', 'value');
    expect(mode(dir)).toBe(0o700);
  });

  it('keeps tokens out of the database and makes the default files private', async () => {
    const home = join(tempDir(), 'home');
    vi.stubEnv('UNISOUL_HOME', home);
    const service = openLocalHandoff();
    const { target } = await service.addTarget({
      agentConnectionId: 'runner',
      provider: 'claude_code_routine',
      fireUrl: ROUTINE_URL,
      token: ROUTINE_TOKEN,
    });
    expect(target).not.toHaveProperty('token');
    await service.store.close();
    expect(mode(home)).toBe(0o700);
    expect(mode(join(home, 'handoff.db'))).toBe(0o600);
    expect(mode(join(home, 'handoff-secrets'))).toBe(0o700);
    for (const name of ['handoff.db', 'handoff.db-wal']) {
      const path = join(home, name);
      try {
        expect(readFileSync(path).includes(ROUTINE_TOKEN)).toBe(false);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  });

  it('leaves a database path outside the Unisoul home alone', async () => {
    vi.stubEnv('UNISOUL_HOME', join(tempDir(), 'home'));
    const dir = join(tempDir(), 'custom');
    mkdirSync(dir, { mode: 0o755 });
    const store = new SqliteHandoffStore({ path: join(dir, 'h.db') });
    expect(mode(dir)).toBe(0o755);
    await store.close();
  });
});

describe('redactSecrets', () => {
  it('removes known secrets and token-shaped text', () => {
    const text = `failed with Bearer abc.def and whsec_xyz and ${ROUTINE_TOKEN}`;
    const out = redactSecrets(text, [ROUTINE_TOKEN]);
    expect(out).not.toContain('abc.def');
    expect(out).not.toContain('whsec_xyz');
    expect(out).not.toContain(ROUTINE_TOKEN);
  });
});
