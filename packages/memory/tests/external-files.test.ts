import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  InMemoryBackend,
  InMemoryMemoryStore,
  LocalMemoryStore,
  MEMORY_SQLITE_SCHEMA_VERSION,
  MemoryBlobStore,
  SqliteMemoryStore,
  callMemoryTool,
  detectHostProvider,
  normalizeFileSourceUrl,
  normalizeHostProvider,
  type BlobStore,
  type FileLinkInput,
  type MemoryBackend,
  type MemoryToolKind,
} from '../src/index.js';
import { MEMORY_V5_FILES_SCHEMA } from './fixtures/memory-v5-files-schema.js';
import {
  BACKENDS,
  expectMemoryError,
  fixtureA as a,
  fixtureB as b,
  harness,
  tempDir,
  testClock,
} from './helpers.js';

const DRIVE = 'https://drive.google.com/file/d/1aBcD_efGhIjKlMnOpQrStUvWxYz01234/view';
const SECRET = `ghp_${'F'.repeat(30)}`;

/** Fails the test if anything asks it for bytes. */
const noBlobs: BlobStore = {
  put: () => Promise.reject(new Error('blob store used')),
  get: () => Promise.reject(new Error('blob store used')),
  has: () => Promise.reject(new Error('blob store used')),
};

for (const { name, make } of BACKENDS) {
  describe(`external Files (${name})`, () => {
    const setup = (blobs?: BlobStore) =>
      harness(make(), { now: testClock().now, ...(blobs ? { blobs } : {}) }).store;

    it('links by address, without touching the blob store', async () => {
      const store = setup(noBlobs);
      const { file, created } = await store.linkFile(
        {
          filename: 'Deck',
          sourceUrl: DRIVE,
          hostLocation: ' Shared Drive / Decks / 2026 ',
          externalId: '1aBcD_efGhIjKlMnOpQrStUvWxYz01234',
          title: 'Deck',
          tags: ['Sales'],
        },
        a,
      );
      expect(created).toBe(true);
      expect(file).toMatchObject({
        storageKind: 'external',
        sizeBytes: null,
        sha256: null,
        mimeType: 'application/octet-stream',
        sourceUrl: DRIVE,
        hostProvider: 'google_drive',
        hostLocation: 'Shared Drive / Decks / 2026',
        externalId: '1aBcD_efGhIjKlMnOpQrStUvWxYz01234',
        tags: ['sales'],
        createdByName: a.actor.name,
      });
      expect(await store.getFile(file.id, a)).toEqual(file);
      await expectMemoryError(store.getFile(file.id, b), 'not_found');
      for (const read of [store.getFileContent(file.id, a), store.getFileText(file.id, {}, a)]) {
        const error = await expectMemoryError(read, 'file_external');
        expect(error.message).toContain('source_url');
        expect(error.details).toMatchObject({
          id: file.id,
          source_url: DRIVE,
          host_provider: 'google_drive',
          host_location: 'Shared Drive / Decks / 2026',
          external_id: '1aBcD_efGhIjKlMnOpQrStUvWxYz01234',
        });
      }
    });

    it('links by location only, and never merges those', async () => {
      const store = setup();
      const input: FileLinkInput = {
        filename: 'deck.key',
        hostProvider: 'local',
        hostLocation: '~/Documents/Braiv/deck.key',
      };
      const first = await store.linkFile(input, a);
      expect(first.file).toMatchObject({ sourceUrl: null, hostProvider: 'local' });
      const second = await store.linkFile(input, a);
      expect(second.created).toBe(true);
      expect(second.file.id).not.toBe(first.file.id);
      const unnamed = await store.linkFile({ filename: 'x', hostLocation: 'Shelf 3' }, a);
      expect(unnamed.file.hostProvider).toBeNull();
    });

    it('returns the File that already links to an address, archived included', async () => {
      const store = setup();
      const link = (sourceUrl: string, scope = a) =>
        store.linkFile({ filename: 'Doc', sourceUrl }, scope);
      const { file } = await link('https://Example.com/a/Doc/?id=X#part');
      for (const same of [
        ' HTTPS://example.com:443/a/Doc?id=X ',
        'https://example.com/a/Doc/?id=X#other',
      ]) {
        expect(await link(same)).toEqual({ file, created: false });
      }
      for (const other of ['https://example.com/a/doc?id=X', 'https://example.com/a/Doc?id=x']) {
        expect((await link(other)).created).toBe(true);
      }
      expect((await link('https://example.com/a/Doc?id=X', b)).created).toBe(true);
      const archived = await store.archiveFile({ fileId: file.id, reason: 'Moved' }, a);
      expect(await link('https://example.com/a/Doc?id=X')).toEqual({
        file: archived,
        created: false,
      });
    });

    it('keeps hosting details on uploaded Files, still one per content', async () => {
      const store = setup(new MemoryBlobStore());
      const input = { filename: 'a.txt', mimeType: 'text/plain', content: 'a', sourceUrl: DRIVE };
      const { file } = await store.addFile(
        { ...input, hostProvider: 'My-Vault', hostLocation: 'Finance', externalId: '7' },
        a,
      );
      expect(file).toMatchObject({
        storageKind: 'uploaded',
        sizeBytes: 1,
        hostProvider: 'my-vault',
        hostLocation: 'Finance',
        externalId: '7',
      });
      expect(await store.addFile(input, a)).toEqual({ file, created: false });
      // An upload and a link to the same address are two Files.
      const linked = await store.linkFile({ filename: 'a.txt', sourceUrl: DRIVE }, a);
      expect(linked.created).toBe(true);
      const other = await store.addFile({ ...input, content: 'b' }, a);
      expect(other).toMatchObject({ created: true, file: { hostProvider: 'google_drive' } });
      expect((await store.getFileText(file.id, {}, a)).text).toBe('a');
    });

    it('filters and searches by where Files are hosted', async () => {
      const store = setup(new MemoryBlobStore());
      await store.addFile({ filename: 'up.txt', mimeType: 'text/plain', content: 'x' }, a);
      await store.linkFile({ filename: 'one', sourceUrl: DRIVE, externalId: 'Key-9' }, a);
      await store.linkFile({ filename: 'two', hostLocation: '~/Decks', hostProvider: 'local' }, a);
      const find = async (options: Parameters<typeof store.listFiles>[0]) =>
        (await store.listFiles(options, a)).items.map(({ filename }) => filename);
      expect(await find({ storageKind: 'external' })).toEqual(['two', 'one']);
      expect(await find({ storageKind: 'uploaded' })).toEqual(['up.txt']);
      expect(await find({ hostProvider: 'Google Drive' })).toEqual(['one']);
      expect(await find({ query: 'decks' })).toEqual(['two']);
      expect(await find({ query: 'key-9 google_drive' })).toEqual(['one']);
      const page = await store.listFiles({ storageKind: 'external', limit: 1 }, a);
      expect(await find({ storageKind: 'external', cursor: page.nextCursor })).toEqual(['one']);
      await expectMemoryError(
        store.listFiles({ storageKind: 'linked' as never }, a),
        'validation_failed',
      );
      await expectMemoryError(store.listFiles({ hostProvider: '../x' }, a), 'validation_failed');
    });

    it('refuses bad links and secrets, and stores nothing', async () => {
      const store = setup();
      const cases: Array<[Partial<FileLinkInput>, string, string]> = [
        [{ sourceUrl: undefined }, 'validation_failed', 'source_url'],
        [{ sourceUrl: ' ', hostLocation: ' ' }, 'validation_failed', 'source_url'],
        [{ sourceUrl: '~/deck.key' }, 'validation_failed', 'source_url'],
        [{ sourceUrl: 'file:///deck.key' }, 'validation_failed', 'source_url'],
        [{ sourceUrl: 'https://me:pw@example.com' }, 'validation_failed', 'source_url'],
        [{ hostProvider: 'a/b' }, 'validation_failed', 'host_provider'],
        [{ hostProvider: 'x'.repeat(65) }, 'validation_failed', 'host_provider'],
        [{ hostLocation: 'x'.repeat(501) }, 'validation_failed', 'host_location'],
        [{ externalId: 'x'.repeat(256) }, 'validation_failed', 'external_id'],
        [{ filename: 'a/b' }, 'validation_failed', 'filename'],
        [{ sourceUrl: `${DRIVE}?key=${SECRET}` }, 'secret_detected', 'source_url'],
        [{ hostLocation: `token ${SECRET}` }, 'secret_detected', 'host_location'],
        [{ externalId: SECRET }, 'secret_detected', 'external_id'],
      ];
      for (const [values, code, field] of cases) {
        const input = { filename: 'Deck', sourceUrl: DRIVE, ...values };
        const error = await expectMemoryError(store.linkFile(input, a), code);
        expect(error.details.field).toBe(field);
      }
      expect((await store.listFiles({ includeArchived: true }, a)).items).toEqual([]);
    });

    it('is cited, named by sources and linted like any File', async () => {
      const store = setup();
      const { file } = await store.linkFile({ filename: 'Deck', sourceUrl: DRIVE }, a);
      const make = async (type: 'note' | 'source', fields = {}) =>
        (await store.commitChange({ ...a, change: { kind: 'create', type, title: type, fields } }))
          .record;
      const note = await make('note');
      const source = await make('source', { file_id: file.id });
      await store.citeFile({ recordId: note.id, fileId: file.id, reason: 'slide 3' }, a);
      expect((await store.listFileCitations(file.id, {}, a)).total).toBe(2);
      expect(await store.listRecordFiles(source.id, a)).toMatchObject([
        { file, citation: { origin: 'source_field' } },
      ]);
      await store.archiveFile({ fileId: file.id, reason: 'Old' }, a);
      expect((await store.lint({}, a)).counts.broken_citation).toBe(2);
      await store.unciteFile({ recordId: note.id, fileId: file.id, reason: 'Gone' }, a);
      expect((await store.lint({}, a)).counts.broken_citation).toBe(1);
      expect(await store.unarchiveFile({ fileId: file.id }, a)).toEqual(file);
    });
  });
}

describe('backends without external Files', () => {
  it('keep uploaded Files and refuse links clearly', async () => {
    const without = new Proxy<MemoryBackend>(new InMemoryBackend(), {
      get(target, property) {
        if (property === 'getExternalFileByUrl') return undefined;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    });
    const store = new LocalMemoryStore(without, { blobs: new MemoryBlobStore() });
    await store.addFile({ filename: 'a.txt', mimeType: 'text/plain', content: 'a' });
    const error = await expectMemoryError(
      store.linkFile({ filename: 'x', sourceUrl: DRIVE }),
      'validation_failed',
    );
    expect(error.message).toContain('external Files');
  });

  it('ask the host before linking', async () => {
    const store = new InMemoryMemoryStore({
      authorizeWrite: () => {
        throw new Error('no');
      },
    });
    await expect(store.linkFile({ filename: 'x', sourceUrl: DRIVE })).rejects.toThrow('no');
  });
});

describe('sqlite: version 5 Files upgrade in place', () => {
  const WS = '00000000-0000-0000-0000-000000000000';
  const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  async function versionFive() {
    const path = join(tempDir(), 'v5.db');
    const store = new SqliteMemoryStore({ path });
    const { record } = await store.commitChange({
      change: { kind: 'create', type: 'note', title: 'Cites' },
    });
    await store.close();
    const db = new DatabaseSync(path);
    db.exec('DROP TABLE workspace_file_citations; DROP TABLE workspace_files');
    db.exec(MEMORY_V5_FILES_SCHEMA);
    const insert = db.prepare(
      `INSERT INTO workspace_files (rowid, id, workspace_id, filename, mime_type, size_bytes, sha256,
         source_url, title, summary, tags, created_at, created_by_agent_connection_id,
         created_by_name, created_by_user_id, archived_at, archived_by_name, archived_reason)
       VALUES (?, ?, ?, ?, 'text/plain', ?, ?, ?, ?, 'Sum', '["q3"]', '2026-12-01T00:00:00.000Z',
         'bot', 'Claude', 'me', ?, ?, ?)`,
    );
    insert.run(4, id(1), WS, 'a.txt', 3, 'a'.repeat(64), DRIVE, 'A', null, null, null);
    const at = '2026-12-02T00:00:00.000Z';
    insert.run(9, id(2), WS, 'b.txt', 4, 'b'.repeat(64), null, null, at, 'Claude', 'Old');
    db.prepare(
      `INSERT INTO workspace_file_citations (id, workspace_id, record_id, file_id, origin,
         created_at, created_by_name) VALUES ('c1', ?, ?, ?, 'cited', ?, 'Claude')`,
    ).run(WS, record.id, id(2), at);
    db.exec('PRAGMA user_version = 5');
    db.close();
    return { path, record };
  }
  const rows = (path: string, table: string) => {
    const db = new DatabaseSync(path);
    const found = db.prepare(`SELECT rowid AS row_id, * FROM ${table} ORDER BY rowid`).all();
    db.close();
    return found;
  };

  it('keeps every row and citation, as uploaded Files', async () => {
    const { path, record } = await versionFive();
    const before = [rows(path, 'workspace_files'), rows(path, 'workspace_file_citations')];
    const store = new SqliteMemoryStore({ path });
    expect(rows(path, 'workspace_files')).toEqual(
      before[0]!.map((row) => ({
        ...row,
        storage_kind: 'uploaded',
        normalized_source_url: null,
        host_provider: null,
        host_location: null,
        external_id: null,
      })),
    );
    expect(rows(path, 'workspace_file_citations')).toEqual(before[1]);
    expect(await store.listRecordFiles(record.id)).toMatchObject([
      { file: { id: id(2), storageKind: 'uploaded', archivedReason: 'Old' } },
    ]);
    await store.linkFile({ filename: 'Deck', sourceUrl: DRIVE, hostLocation: 'Drive' });
    await store.close();

    const db = new DatabaseSync(path);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: MEMORY_SQLITE_SCHEMA_VERSION,
    });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    for (const change of [
      "filename = 'x'",
      "storage_kind = 'external'",
      "source_url = 'https://example.com'",
      "normalized_source_url = 'https://example.com'",
      "host_provider = 'web'",
      "host_location = 'x'",
      "external_id = 'x'",
      'sha256 = NULL',
      'size_bytes = NULL',
    ]) {
      expect(() => db.exec(`UPDATE workspace_files SET ${change}`)).toThrow(/immutable/);
    }
    // A citation still holds on to its File.
    db.exec('PRAGMA foreign_keys = ON');
    expect(() => db.prepare('DELETE FROM workspace_files WHERE id = ?').run(id(2))).toThrow(
      /FOREIGN KEY/,
    );
    db.close();
  });

  it('refuses rows that are neither uploaded nor external', async () => {
    const { path } = await versionFive();
    await new SqliteMemoryStore({ path }).close();
    const db = new DatabaseSync(path);
    const hash = 'c'.repeat(64);
    const insert = (kind: string, values: Record<string, string | number>) => {
      const row = {
        id: id(50),
        workspace_id: WS,
        storage_kind: kind,
        filename: 'x',
        mime_type: 'text/plain',
        created_at: 'x',
        created_by_name: 'x',
        ...values,
      };
      const names = Object.keys(row);
      return () =>
        db
          .prepare(
            `INSERT INTO workspace_files (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
          )
          .run(...Object.values(row));
    };
    for (const bad of [
      insert('uploaded', {}),
      insert('uploaded', { sha256: hash }),
      insert('uploaded', { sha256: hash, size_bytes: 0 }),
      insert('uploaded', { sha256: 'nope', size_bytes: 1 }),
      insert('external', {}),
      insert('external', { host_location: 'x', sha256: hash }),
      insert('external', { host_location: 'x', size_bytes: 1 }),
      insert('external', { source_url: DRIVE }),
      insert('linked', { host_location: 'x' }),
    ]) {
      expect(bad).toThrow(/CHECK/);
    }
    expect(insert('external', { host_location: 'x' })).not.toThrow();
    db.close();
  });

  it('leaves the file as it was when the upgrade fails', async () => {
    const { path } = await versionFive();
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE workspace_files_v6 (x)');
    db.close();
    const before = rows(path, 'workspace_files');
    expect(() => new SqliteMemoryStore({ path })).toThrow(/already exists/);
    expect(rows(path, 'workspace_files')).toEqual(before);
  });
});

describe('hosting rules', () => {
  it('works out the provider from the address', () => {
    const cases: Array<[string, string]> = [
      [DRIVE, 'google_drive'],
      ['https://docs.google.com/document/d/x', 'google_drive'],
      ['https://onedrive.live.com/?id=1', 'onedrive'],
      ['https://1drv.ms/x', 'onedrive'],
      ['https://acme.sharepoint.com/x', 'sharepoint'],
      ['https://www.dropbox.com/s/x', 'dropbox'],
      ['https://www.icloud.com/iclouddrive/x', 'icloud'],
      ['https://www.notion.so/x', 'notion'],
      ['https://acme.notion.site/x', 'notion'],
      ['https://www.figma.com/design/x', 'figma'],
      ['https://GitHub.com/a/b', 'github'],
      ['https://bucket.s3.eu-west-1.amazonaws.com/x', 's3'],
      ['https://bucket.s3-us-west-2.amazonaws.com/x', 's3'],
      ['https://s3.amazonaws.com/bucket/x', 's3'],
      ['https://acct.blob.core.windows.net/c/x', 'azure_blob'],
      ['https://storage.googleapis.com/b/x', 'gcs'],
      ['https://storage.cloud.google.com/b/x', 'gcs'],
      ['https://example.com/x', 'web'],
      ['https://ec2.amazonaws.com/x', 'web'],
      // Lookalikes are not the provider.
      ['https://notdropbox.com/x', 'web'],
      ['https://github.com.evil.example/x', 'web'],
      ['https://example.com/?u=https://figma.com', 'web'],
    ];
    for (const [url, provider] of cases)
      expect([url, detectHostProvider(url)]).toEqual([url, provider]);
    expect(detectHostProvider(null)).toBeNull();
  });

  it('writes providers one way and accepts custom ones', () => {
    for (const value of ['Google Drive', 'google-drive', ' GOOGLE_DRIVE ']) {
      expect(normalizeHostProvider(value)).toBe('google_drive');
    }
    expect(normalizeHostProvider('box-eu')).toBe('box-eu');
    expect(normalizeHostProvider('')).toBeNull();
    for (const bad of ['_x', 'a.b', 'é', 5]) {
      expect(() => normalizeHostProvider(bad)).toThrow(/host_provider/);
    }
  });

  it('normalizes addresses for matching', () => {
    const cases: Array<[string, string]> = [
      ['HTTP://Example.COM:80/', 'http://example.com'],
      ['https://example.com:8443/A/', 'https://example.com:8443/A'],
      ['https://example.com/a//', 'https://example.com/a/'],
      ['https://example.com/a/?b=/#c', 'https://example.com/a?b=/'],
    ];
    for (const [url, normal] of cases) expect(normalizeFileSourceUrl(url)).toBe(normal);
  });
});

describe('external File tool actions', () => {
  function setup() {
    const store = new InMemoryMemoryStore();
    return async (kind: MemoryToolKind, args: Record<string, unknown>) => {
      const result = await callMemoryTool(store, kind, args, { files: true });
      return result.ok
        ? (result.payload as Record<string, unknown> & { file: { id: string } })
        : { ...result.error, file: { id: '' } };
    };
  }

  it('links, lists and says where the content is', async () => {
    const call = setup();
    const link = { action: 'link_file', filename: 'notes.md', source_url: DRIVE };
    const linked = await call('write', {
      ...link,
      mime_type: 'text/markdown',
      host_location: 'Shared Drive',
      external_id: '1aBcD',
    });
    const where = {
      storage_kind: 'external',
      source_url: DRIVE,
      host_provider: 'google_drive',
      host_location: 'Shared Drive',
      external_id: '1aBcD',
    };
    expect(linked).toMatchObject({
      action: 'link_file',
      created: true,
      file: { ...where, sha256: null, size_bytes: null, is_text: false },
    });
    expect(await call('write', link)).toMatchObject({
      created: false,
      file: { id: linked.file.id },
      message: expect.stringContaining('already links'),
    });
    const content = await call('read', { action: 'file_content', file_id: linked.file.id });
    expect(content).toMatchObject({
      action: 'file_content',
      file: { id: linked.file.id },
      content_available: false,
      ...where,
      message: expect.stringContaining('hosted elsewhere'),
    });
    expect(content).not.toHaveProperty('text');
    const listed = { items: [{ id: linked.file.id }] };
    expect(await call('read', { action: 'files', storage_kind: 'external' })).toMatchObject(listed);
    expect(await call('read', { action: 'files', host_provider: 'google_drive' })).toMatchObject(
      listed,
    );
    expect(await call('read', { action: 'files', host_provider: 'figma' })).toMatchObject({
      items: [],
    });
    expect(await call('read', { action: 'files', storage_kind: 'x' })).toMatchObject({
      details: { field: 'storage_kind' },
    });
  });

  it('add_file links without content, and uploads with it', async () => {
    const call = setup();
    const add = { action: 'add_file', filename: 'deck.key', host_location: '~/deck.key' };
    expect(await call('write', add)).toMatchObject({ file: { storage_kind: 'external' } });
    const upload = { ...add, content: 'x', mime_type: 'text/plain' };
    expect(await call('write', upload)).toMatchObject({
      file: { storage_kind: 'uploaded', host_location: '~/deck.key', is_text: true },
    });
    // Empty content is a mistake, not a link.
    for (const [args, field] of [
      [{ ...upload, content: '' }, 'content'],
      [{ ...add, content: 'y' }, 'mime_type'],
      [{ action: 'add_file', filename: 'x', mime_type: 'text/plain' }, 'content'],
      [{ action: 'link_file', filename: 'x' }, 'source_url'],
      [{ action: 'link_file', source_url: DRIVE }, 'filename'],
    ] as const) {
      expect(await call('write', args)).toMatchObject({
        code: 'validation_failed',
        details: { field },
      });
    }
    expect(await call('write', { ...add, action: 'link_file', content: 'x' })).toMatchObject({
      code: 'unknown_field',
    });
  });
});
