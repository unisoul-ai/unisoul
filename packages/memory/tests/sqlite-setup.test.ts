import { chmodSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteMemoryStore, isDefaultMemoryDbPath, isUnderUnisoulHome } from '../src/index.js';
import { tempDir } from './helpers.js';

const posix = process.platform !== 'win32';
const mode = (path: string) => statSync(path).mode & 0o777;

describe('isDefaultMemoryDbPath', () => {
  it('matches only ~/.unisoul/memory.db', () => {
    expect(
      isDefaultMemoryDbPath('/home/someone/.unisoul/memory.db', { homedir: '/home/someone' }),
    ).toBe(true);
    expect(
      isDefaultMemoryDbPath('/home/someone/.unisoul/../.unisoul/memory.db', {
        homedir: '/home/someone',
      }),
    ).toBe(true);
    expect(isDefaultMemoryDbPath('/home/someone/lib/memory.db', { homedir: '/home/someone' })).toBe(
      false,
    );
    expect(
      isDefaultMemoryDbPath('/home/someone/.unisoul/other.db', { homedir: '/home/someone' }),
    ).toBe(false);
    expect(isDefaultMemoryDbPath(':memory:', { homedir: '/home/someone' })).toBe(false);
  });
});

describe.skipIf(!posix)('default database permissions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function fakeHome(): string {
    const home = tempDir();
    vi.stubEnv('HOME', home);
    expect(homedir()).toBe(home);
    return home;
  }

  it('creates ~/.unisoul as 0700 and memory.db and its WAL files as 0600', async () => {
    const home = fakeHome();
    const store = new SqliteMemoryStore();
    await store.commitChange({ change: { kind: 'create', type: 'note', title: 'Private' } });
    const dir = join(home, '.unisoul');
    expect(mode(dir)).toBe(0o700);
    for (const name of ['memory.db', 'memory.db-wal', 'memory.db-shm']) {
      expect(existsSync(join(dir, name))).toBe(true);
      expect(mode(join(dir, name))).toBe(0o600);
    }
    await store.close();
  });

  it('tightens an existing ~/.unisoul folder and memory.db', async () => {
    const home = fakeHome();
    const dir = join(home, '.unisoul');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    writeFileSync(join(dir, 'memory.db'), '');
    chmodSync(join(dir, 'memory.db'), 0o644);
    const store = new SqliteMemoryStore({ path: join(dir, 'memory.db') });
    expect(mode(dir)).toBe(0o700);
    expect(mode(join(dir, 'memory.db'))).toBe(0o600);
    await store.close();
  });

  it('makes memory.db owner-only inside $UNISOUL_HOME', async () => {
    fakeHome();
    const home = join(tempDir(), 'unisoul-home');
    vi.stubEnv('UNISOUL_HOME', home);
    const store = new SqliteMemoryStore();
    await store.commitChange({ change: { kind: 'create', type: 'note', title: 'Private' } });
    expect(mode(home)).toBe(0o700);
    for (const name of ['memory.db', 'memory.db-wal', 'memory.db-shm']) {
      expect(existsSync(join(home, name))).toBe(true);
      expect(mode(join(home, name))).toBe(0o600);
    }
    await store.close();
  });

  it('follows an explicit privateFiles choice', async () => {
    fakeHome();
    const custom = join(tempDir(), 'custom');
    mkdirSync(custom, { mode: 0o755 });
    chmodSync(custom, 0o755);
    const store = new SqliteMemoryStore({ path: join(custom, 'memory.db'), privateFiles: true });
    expect(mode(custom)).toBe(0o700);
    expect(mode(join(custom, 'memory.db'))).toBe(0o600);
    await store.close();

    const home = join(tempDir(), 'unisoul-home');
    vi.stubEnv('UNISOUL_HOME', home);
    mkdirSync(home, { mode: 0o755 });
    chmodSync(home, 0o755);
    const path = join(home, 'memory.db');
    writeFileSync(path, '');
    chmodSync(path, 0o644);
    const open = new SqliteMemoryStore({ path, privateFiles: false });
    expect(mode(home)).toBe(0o755);
    expect(mode(path)).toBe(0o644);
    await open.close();
  });

  it('leaves a custom path alone', async () => {
    fakeHome();
    const dir = join(tempDir(), 'custom');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    const path = join(dir, 'memory.db');
    writeFileSync(path, '');
    chmodSync(path, 0o644);
    const store = new SqliteMemoryStore({ path });
    expect(mode(dir)).toBe(0o755);
    expect(mode(path)).toBe(0o644);
    await store.close();
  });
});

describe('FTS5 requirement', () => {
  it('opens on a Node.js build with FTS5', async () => {
    const store = new SqliteMemoryStore({ path: ':memory:' });
    await store.close();
  });

  it('names the Node.js version requirement when FTS5 is missing', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const original = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (
      this: InstanceType<typeof DatabaseSync>,
      sql: string,
    ) {
      if (sql === 'PRAGMA compile_options') {
        return { all: () => [{ compile_options: 'THREADSAFE=1' }] } as unknown as ReturnType<
          typeof original
        >;
      }
      return original.call(this, sql);
    });
    try {
      expect(() => new SqliteMemoryStore({ path: ':memory:' })).toThrow(
        /SQLite with FTS5, which Node\.js 22\.16 and newer include.*Upgrade Node\.js to 22\.16 or newer/,
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe('isUnderUnisoulHome', () => {
  it('matches files inside $UNISOUL_HOME, else ~/.unisoul', () => {
    const opts = { homedir: '/home/someone' };
    expect(isUnderUnisoulHome('/home/someone/.unisoul/memory.db', {}, opts)).toBe(true);
    expect(isUnderUnisoulHome('/srv/u/memory.db', { UNISOUL_HOME: '/srv/u' }, opts)).toBe(true);
    expect(isUnderUnisoulHome('/home/someone/u/m.db', { UNISOUL_HOME: '~/u' }, opts)).toBe(true);
    expect(
      isUnderUnisoulHome('/home/someone/.unisoul/memory.db', { UNISOUL_HOME: '/srv/u' }, opts),
    ).toBe(false);
    expect(isUnderUnisoulHome('/srv/u', { UNISOUL_HOME: '/srv/u' }, opts)).toBe(false);
    expect(isUnderUnisoulHome('/srv/u/../other/memory.db', { UNISOUL_HOME: '/srv/u' }, opts)).toBe(
      false,
    );
    expect(isUnderUnisoulHome('/srv/u/..memory.db', { UNISOUL_HOME: '/srv/u' }, opts)).toBe(true);
    expect(isUnderUnisoulHome('/srv/u/../memory.db', { UNISOUL_HOME: '/srv/u' }, opts)).toBe(false);
    expect(isUnderUnisoulHome(':memory:', {}, opts)).toBe(false);
  });
});
