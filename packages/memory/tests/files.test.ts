import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  InMemoryBackend,
  InMemoryMemoryStore,
  LocalBlobStore,
  LocalMemoryStore,
  MEMORY_SQLITE_SCHEMA_VERSION,
  MemoryBlobStore,
  SqliteMemoryStore,
  WORKSPACE_FILE_LIMITS,
  blobSha256,
  isTextMimeType,
  normalizeFilename,
  normalizeMimeType,
  readFileText,
  type FileAddInput,
  type MemoryBackend,
  type MemoryCreateChange,
} from '../src/index.js';
import {
  BACKENDS,
  expectMemoryError,
  fixtureA as a,
  fixtureB as b,
  harness,
  tempDir,
  testClock,
} from './helpers.js';

const TEXT: FileAddInput = { filename: 'notes.md', mimeType: 'text/markdown', content: '# Hi' };

function setupWith(make: (typeof BACKENDS)[number]['make']) {
  const blobs = new MemoryBlobStore();
  const { store, backend } = harness(make(), { now: testClock().now, blobs });
  const add = async (values: Partial<FileAddInput> = {}) =>
    (await store.addFile({ ...TEXT, ...values }, a)).file;
  const create = async (
    title: string,
    type: MemoryCreateChange['type'] = 'note',
    fields: Record<string, unknown> = {},
  ) => (await store.commitChange({ ...a, change: { kind: 'create', type, title, fields } })).record;
  const setFields = async (id: string, fields: Record<string, unknown>) => {
    const { record } = await store.getRecord(id, a);
    return store.commitChange({
      ...a,
      change: {
        kind: 'update',
        id,
        expectedRevision: record.revision,
        reason: 'Fields',
        patch: { fields },
      },
    });
  };
  return { store, backend, blobs, add, create, setFields };
}

for (const { name, make } of BACKENDS) {
  const setup = () => setupWith(make);

  describe(`Files (${name})`, () => {
    it('stores the bytes with their hash, size and who added them', async () => {
      const { store } = setup();
      const bytes = Uint8Array.from([0, 159, 146, 150, 255]);
      const { file, created } = await store.addFile(
        {
          filename: ' scan.PDF ',
          mimeType: 'Application/PDF; version=1',
          content: bytes,
          title: ' Scan ',
          summary: 'First page',
          sourceUrl: 'https://example.com/scan.pdf',
          tags: ['Legal', 'legal'],
        },
        a,
      );
      expect(created).toBe(true);
      expect(file).toMatchObject({
        workspaceId: a.workspaceId,
        filename: 'scan.PDF',
        mimeType: 'application/pdf',
        sizeBytes: 5,
        sha256: blobSha256(bytes),
        title: 'Scan',
        summary: 'First page',
        sourceUrl: 'https://example.com/scan.pdf',
        tags: ['legal'],
        createdByName: a.actor.name,
        createdByAgentConnectionId: a.actor.agentConnectionId,
        archivedAt: null,
      });
      expect(await store.getFile(file.id, a)).toEqual(file);
      const content = await store.getFileContent(file.id, a);
      expect([...content.bytes]).toEqual([...bytes]);
      await expectMemoryError(store.getFileText(file.id, {}, a), 'validation_failed');
      await expectMemoryError(store.getFile(file.id, b), 'not_found');
      await expectMemoryError(store.getFileContent(file.id, b), 'not_found');
      await expectMemoryError(store.getFile('notes.md', a), 'validation_failed');
    });

    it('keeps the first File when the same bytes come again', async () => {
      const { store, add } = setup();
      const first = await add({ title: 'First' });
      const again = await store.addFile({ ...TEXT, filename: 'copy.md', title: 'Second' }, a);
      expect(again).toEqual({ file: first, created: false });
      await store.archiveFile({ fileId: first.id, reason: 'Old' }, a);
      // Adding never unarchives.
      const archived = await store.addFile(TEXT, a);
      expect(archived).toMatchObject({ created: false, file: { id: first.id, title: 'First' } });
      expect(archived.file.archivedAt).not.toBeNull();
      expect((await store.addFile(TEXT, b)).created).toBe(true);
    });

    it('archives and unarchives without touching anything else', async () => {
      const { store, add } = setup();
      const file = await add();
      const archived = await store.archiveFile({ fileId: file.id, reason: 'Replaced' }, a);
      expect(archived).toEqual({
        ...file,
        archivedAt: expect.any(Date),
        archivedByName: a.actor.name,
        archivedByAgentConnectionId: a.actor.agentConnectionId,
        archivedReason: 'Replaced',
      });
      expect(await store.getFile(file.id, a)).toEqual(archived);
      expect((await store.listFiles({}, a)).items).toEqual([]);
      expect((await store.listFiles({ includeArchived: true }, a)).items).toEqual([archived]);
      expect((await store.getFileText(file.id, {}, a)).text).toBe('# Hi');
      await expectMemoryError(
        store.archiveFile({ fileId: file.id, reason: 'x' }, a),
        'record_archived',
      );
      expect(await store.unarchiveFile({ fileId: file.id }, a)).toEqual(file);
      expect(await store.getFile(file.id, a)).toEqual(file);
      await expectMemoryError(store.unarchiveFile({ fileId: file.id }, a), 'validation_failed');
      await expectMemoryError(
        store.archiveFile({ fileId: file.id, reason: ' ' }, a),
        'validation_failed',
      );
      await expectMemoryError(store.archiveFile({ fileId: file.id, reason: 'x' }, b), 'not_found');
    });

    it('lists newest first in pages, filtered', async () => {
      const { store, add } = setup();
      const ids: string[] = [];
      for (let n = 0; n < 5; n += 1) {
        const file = await add({
          content: `file ${n}`,
          title: `Report ${n}`,
          ...(n % 2 ? { tags: ['odd'], mimeType: 'text/csv' } : {}),
        });
        ids.unshift(file.id);
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await store.listFiles({ query: 'REPORT', limit: 2, cursor }, a);
        seen.push(...page.items.map((file) => file.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(ids);
      const find = async (options: Parameters<typeof store.listFiles>[0]) =>
        (await store.listFiles(options, a)).items.map(({ title }) => title);
      expect(await find({ tag: 'ODD' })).toEqual(['Report 3', 'Report 1']);
      expect(await find({ mimeType: 'text/csv', limit: 1 })).toEqual(['Report 3']);
      expect(await find({ mimeType: 'text/*', query: '2 report' })).toEqual(['Report 2']);
      expect(await find({ query: 'file 1' })).toEqual([]);
      for (const bad of [{ limit: 0 }, { cursor: 'x' }, { mimeType: 'csv' }, { mimeType: '*/*' }]) {
        await expectMemoryError(store.listFiles(bad, a), 'validation_failed');
      }
      expect((await store.listFiles({}, b)).items).toEqual([]);
    });

    it('says when stored content is missing or damaged, and adding it again repairs it', async () => {
      const { store, blobs, add } = setup();
      const file = await add();
      const ref = { workspaceId: a.workspaceId, sha256: file.sha256! };
      blobs.delete(ref);
      const missing = await expectMemoryError(
        store.getFileText(file.id, {}, a),
        'file_content_unavailable',
      );
      expect(missing.message).toContain('missing');
      (blobs as unknown as { blobs: Map<string, Uint8Array> }).blobs.set(
        `${ref.workspaceId}/${ref.sha256}`,
        Uint8Array.from([1]),
      );
      const damaged = await expectMemoryError(
        store.getFileContent(file.id, a),
        'file_content_unavailable',
      );
      expect(damaged.message).toContain('hash');
      expect((await store.addFile(TEXT, a)).created).toBe(false);
      expect((await store.getFileText(file.id, {}, a)).text).toBe('# Hi');
    });

    it('refuses bad input and secrets, and stores nothing', async () => {
      const { store } = setup();
      const secret = `ghp_${'F'.repeat(30)}`;
      const cases: Array<[Partial<FileAddInput>, string, string]> = [
        [{ filename: '../x.md' }, 'validation_failed', 'filename'],
        [{ mimeType: 'markdown' }, 'validation_failed', 'mime_type'],
        [{ content: '' }, 'validation_failed', 'content'],
        [{ content: 5 as never }, 'validation_failed', 'content'],
        [{ sourceUrl: 'file:///etc/passwd' }, 'validation_failed', 'source_url'],
        [{ sourceUrl: 'https://me:pass@example.com/' }, 'validation_failed', 'source_url'],
        [{ summary: 'x'.repeat(2_001) }, 'validation_failed', 'summary'],
        [{ content: `token ${secret}` }, 'secret_detected', 'content'],
        [
          { content: Buffer.from(`token ${secret}`), mimeType: 'application/octet-stream' },
          'secret_detected',
          'content',
        ],
        [{ title: secret }, 'secret_detected', 'title'],
      ];
      for (const [values, code, field] of cases) {
        const error = await expectMemoryError(store.addFile({ ...TEXT, ...values }, a), code);
        expect(error.details.field).toBe(field);
      }
      const big = await expectMemoryError(
        store.addFile({ ...TEXT, content: new Uint8Array(WORKSPACE_FILE_LIMITS.bytesMax + 1) }, a),
        'validation_failed',
      );
      expect(big.details.field).toBe('content');
      expect((await store.listFiles({ includeArchived: true }, a)).items).toEqual([]);
    });

    it('cites a File from any record, readable from both ends', async () => {
      const { store, add, create } = setup();
      const [file, other] = [await add(), await add({ content: 'other' })];
      const note = await create('Churn');
      const decision = await create('Drop the plan', 'decision');
      const cited = await store.citeFile(
        { recordId: note.ref!, fileId: file.id, reason: 'p. 12' },
        a,
      );
      expect(cited).toMatchObject({
        created: true,
        citation: { origin: 'cited', reason: 'p. 12', recordId: note.id, fileId: file.id },
        record: { id: note.id, ref: note.ref, revision: 1 },
        file,
      });
      await store.citeFile({ recordId: decision.id, fileId: file.id }, a);
      await store.citeFile({ recordId: note.id, fileId: other.id }, a);
      // Citing again changes nothing.
      expect(
        await store.citeFile({ recordId: note.id, fileId: file.id, reason: 'p. 13' }, a),
      ).toMatchObject({ created: false, citation: { id: cited.citation.id, reason: 'p. 12' } });

      const citations = await store.listFileCitations(file.id, {}, a);
      expect(citations).toMatchObject({ file: { id: file.id }, total: 2, truncated: false });
      expect(citations.citations.map(({ record }) => record.title)).toEqual([
        'Churn',
        'Drop the plan',
      ]);
      const files = await store.listRecordFiles(note.id, a);
      expect(files.map(({ file: { id } }) => id)).toEqual([file.id, other.id]);
      expect((await store.getRecord(note.id, a)).files).toEqual(files);
      expect(await store.getRecord((await create('Plain')).id, a)).not.toHaveProperty('files');
      // Citing leaves the File and the record as they were.
      expect(await store.getFile(file.id, a)).toEqual(file);
      expect(await store.getHistory(note.id, {}, a)).toHaveLength(1);

      const removed = await store.unciteFile(
        { recordId: note.id, fileId: file.id, reason: 'Wrong page' },
        a,
      );
      expect(removed.citation).toMatchObject({
        id: cited.citation.id,
        removedByName: a.actor.name,
        removedReason: 'Wrong page',
      });
      expect((await store.listFileCitations(file.id, {}, a)).total).toBe(1);
      const input = { recordId: note.id, fileId: file.id };
      await expectMemoryError(store.unciteFile({ ...input, reason: 'x' }, a), 'not_found');
      expect((await store.citeFile(input, a)).created).toBe(true);
    });

    it('keeps citations inside the workspace and off archived ends', async () => {
      const { store, add, create } = setup();
      const file = await add();
      const note = await create('Note');
      const input = { recordId: note.id, fileId: file.id };
      const foreign = (await store.addFile({ ...TEXT, content: 'theirs' }, b)).file;
      await expectMemoryError(store.citeFile({ ...input, fileId: foreign.id }, a), 'not_found');
      await expectMemoryError(store.citeFile(input, b), 'not_found');
      await expectMemoryError(store.listFileCitations(file.id, {}, b), 'not_found');
      await expectMemoryError(store.listRecordFiles(note.id, b), 'not_found');

      await store.citeFile(input, a);
      await store.archiveFile({ fileId: file.id, reason: 'Old' }, a);
      expect(await store.listRecordFiles(note.id, a)).toHaveLength(1);
      const second = await create('Second');
      await expectMemoryError(
        store.citeFile({ ...input, recordId: second.id }, a),
        'record_archived',
      );
      await store.unarchiveFile({ fileId: file.id }, a);
      await store.commitChange({ ...a, change: { kind: 'archive', id: note.id, reason: 'Old' } });
      expect((await store.listFileCitations(file.id, {}, a)).total).toBe(0);
      expect((await store.listFileCitations(file.id, { includeArchived: true }, a)).total).toBe(1);
      await expectMemoryError(store.unciteFile({ ...input, reason: 'x' }, a), 'record_archived');
    });

    it("keeps a source's file_id and its citation in step", async () => {
      const { store, add, create, setFields } = setup();
      const [one, two] = [await add(), await add({ content: 'two' })];
      const source = await create('Report', 'source', { file_id: one.id.toUpperCase() });
      expect(source.fields.file_id).toBe(one.id);
      const cited = async () =>
        (await store.listRecordFiles(source.id, a)).map(({ file, citation }) => [
          file.id,
          citation.origin,
        ]);
      expect(await cited()).toEqual([[one.id, 'source_field']]);
      const refused = await expectMemoryError(
        store.unciteFile({ recordId: source.id, fileId: one.id, reason: 'x' }, a),
        'validation_failed',
      );
      expect(refused.details.field).toBe('fields.file_id');

      await setFields(source.id, { file_id: two.id });
      expect(await cited()).toEqual([[two.id, 'source_field']]);
      expect((await store.listFileCitations(one.id, {}, a)).total).toBe(0);
      await setFields(source.id, { author: 'Ana' });
      expect(await cited()).toEqual([[two.id, 'source_field']]);

      // A citation made by hand outlives the field.
      await store.citeFile({ recordId: source.id, fileId: one.id }, a);
      await setFields(source.id, { file_id: one.id });
      await setFields(source.id, { file_id: null });
      expect(await cited()).toEqual([[one.id, 'cited']]);
      expect((await store.getRecord(source.id, a)).record.fields).toEqual({ author: 'Ana' });
    });

    it('refuses a file_id it cannot cite and saves none of the write', async () => {
      const { store, add, create, setFields } = setup();
      const file = await add();
      const foreign = (await store.addFile({ ...TEXT, content: 'theirs' }, b)).file;
      const source = await create('Report', 'source');
      for (const [id, code] of [
        ['nope', 'validation_failed'],
        [foreign.id, 'not_found'],
      ] as const) {
        await expectMemoryError(setFields(source.id, { file_id: id }), code);
        await expectMemoryError(create('Another', 'source', { file_id: id }), code);
      }
      await store.archiveFile({ fileId: file.id, reason: 'Old' }, a);
      await expectMemoryError(setFields(source.id, { file_id: file.id }), 'record_archived');
      await expectMemoryError(create('Note', 'note', { file_id: file.id }), 'validation_failed');
      expect((await store.getRecord(source.id, a)).record.revision).toBe(1);
      expect((await store.search({}, a)).items).toHaveLength(1);
    });

    it('lint reports citations of archived Files', async () => {
      const { store, add, create } = setup();
      const file = await add({ title: 'Q3 report' });
      const source = await create('Report', 'source', { file_id: file.id });
      const clean = await store.lint({}, a);
      expect(clean.counts).toMatchObject({ broken_citation: 0, empty_page: 0 });
      await store.archiveFile({ fileId: file.id, reason: 'Old' }, a);
      const report = await store.lint({}, a);
      expect(report.counts.broken_citation).toBe(1);
      expect(report.total).toBe(clean.total + 1);
      expect(report.findings.find(({ kind }) => kind === 'broken_citation')).toMatchObject({
        severity: 'warning',
        record: { id: source.id },
        file: { id: file.id, filename: 'notes.md', title: 'Q3 report' },
      });
    });
  });
}

describe('stores without Files', () => {
  it('keep working, and refuse Files clearly', async () => {
    const inner = new InMemoryBackend();
    const without = new Proxy<MemoryBackend>(inner, {
      get(target, property) {
        if (/File/.test(String(property))) return undefined;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    });
    const blobs = new MemoryBlobStore();
    const store = new LocalMemoryStore(without, { blobs });
    const { record } = await store.commitChange({
      change: { kind: 'create', type: 'source', title: 'S' },
    });
    expect((await store.getRecord(record.id)).record.title).toBe('S');
    expect((await store.lint()).counts.broken_citation).toBe(0);
    const calls = [store.addFile(TEXT), store.listFiles(), store.listRecordFiles(record.id)];
    for (const call of calls) {
      expect((await expectMemoryError(call, 'validation_failed')).message).toContain('Files');
    }
  });

  it('need a blob store to add or read content', async () => {
    const store = new LocalMemoryStore(new InMemoryBackend());
    await expectMemoryError(store.addFile(TEXT), 'validation_failed');
    expect((await store.listFiles()).items).toEqual([]);
  });

  it('ask the host before any File write, and before storing bytes', async () => {
    const blobs = new MemoryBlobStore();
    const store = new InMemoryMemoryStore({
      blobs,
      authorizeWrite: () => {
        throw new Error('no');
      },
    });
    await expect(store.addFile(TEXT)).rejects.toThrow('no');
    expect((blobs as unknown as { blobs: Map<string, unknown> }).blobs.size).toBe(0);
    const id = '00000000-0000-4000-8000-000000000001';
    const input = { recordId: id, fileId: id, reason: 'x' };
    for (const call of [
      store.archiveFile(input),
      store.unarchiveFile(input),
      store.citeFile(input),
      store.unciteFile(input),
    ]) {
      await expect(call).rejects.toThrow('no');
    }
  });
});

describe('sqlite Files', () => {
  it('upgrades a version 4 database in place', async () => {
    const path = join(tempDir(), 'memory.db');
    let store = new SqliteMemoryStore({ path });
    const { record } = await store.commitChange({
      change: { kind: 'create', type: 'source', title: 'Kept' },
    });
    await store.close();
    const db = new DatabaseSync(path);
    db.exec('DROP TABLE workspace_file_citations; DROP TABLE workspace_files');
    db.exec('PRAGMA user_version = 4');
    db.close();

    store = new SqliteMemoryStore({ path });
    const { file } = await store.addFile(TEXT);
    await store.citeFile({ recordId: record.id, fileId: file.id });
    await store.close();
    const check = new DatabaseSync(path);
    expect(check.prepare('PRAGMA user_version').get()).toEqual({
      user_version: MEMORY_SQLITE_SCHEMA_VERSION,
    });
    expect(check.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // The database itself refuses to change a File.
    for (const change of [
      "filename = 'x'",
      `sha256 = '${'0'.repeat(64)}'`,
      "tags = '[]'",
      'size_bytes = 9',
    ]) {
      expect(() => check.exec(`UPDATE workspace_files SET ${change}`)).toThrow(/immutable/);
    }
    check.close();
    store = new SqliteMemoryStore({ path });
    expect((await store.getFileText(file.id)).text).toBe('# Hi');
    expect((await store.getRecord(record.id)).files).toHaveLength(1);
    await store.close();
  });

  it('keeps the bytes in a folder next to the database, by hash', async () => {
    const dir = tempDir();
    const store = new SqliteMemoryStore({ path: join(dir, 'memory.db'), privateFiles: true });
    expect(readdirSync(dir)).not.toContain('memory-files');
    const { file } = await store.addFile({ ...TEXT, filename: 'CON.md' });
    await store.close();
    const root = join(dir, 'memory-files');
    const folder = join(root, file.workspaceId, file.sha256!.slice(0, 2));
    // Only the blob: no temporary file is left.
    expect(readdirSync(folder)).toEqual([file.sha256!]);
    expect(readFileSync(join(folder, file.sha256!), 'utf8')).toBe('# Hi');
    if (process.platform !== 'win32') {
      for (const path of [root, folder]) expect(statSync(path).mode & 0o777).toBe(0o700);
      expect(statSync(join(folder, file.sha256!)).mode & 0o777).toBe(0o600);
    }

    const readOnly = new SqliteMemoryStore({ path: join(dir, 'memory.db'), readOnly: true });
    expect((await readOnly.getFileText(file.id)).text).toBe('# Hi');
    await expect(readOnly.addFile({ ...TEXT, content: 'new' })).rejects.toThrow(/read-only/);
    await readOnly.close();
    expect(readdirSync(join(root, file.workspaceId))).toHaveLength(1);
  });

  it('replaces a damaged blob', async () => {
    const blobs = new LocalBlobStore({ dir: join(tempDir(), 'files') });
    const bytes = Buffer.from('good');
    const ref = { workspaceId: a.workspaceId, sha256: blobSha256(bytes) };
    mkdirSync(join(blobs.pathOf(ref), '..'), { recursive: true });
    writeFileSync(blobs.pathOf(ref), 'bad');
    await blobs.put(ref, bytes);
    expect(Buffer.from((await blobs.get(ref))!).toString()).toBe('good');
  });
});

describe('File rules', () => {
  it('takes plain file names only', () => {
    expect(normalizeFilename(' Q3 — отчёт.pdf ')).toBe('Q3 — отчёт.pdf');
    expect(normalizeFilename('cafe\u0301.md')).toBe('café.md');
    for (const bad of ['', ' ', '.', '..', 'a/b', 'a\\b', 'a\0b', 'a\nb', 'é'.repeat(128), 5]) {
      expect(() => normalizeFilename(bad)).toThrow(/filename/);
    }
  });

  it('normalises MIME types and knows which are text', () => {
    expect(normalizeMimeType('Text/Plain; charset=UTF-8')).toBe('text/plain');
    for (const bad of ['text', 'text/', '/csv', 'text/*', 'a b/c', `text/${'x'.repeat(130)}`, 1]) {
      expect(() => normalizeMimeType(bad)).toThrow(/mime_type/);
    }
    for (const type of ['text/csv', 'application/json', 'application/ld+json', 'image/svg+xml']) {
      expect(isTextMimeType(type)).toBe(true);
    }
    for (const type of ['application/pdf', 'image/png', 'application/octet-stream']) {
      expect(isTextMimeType(type)).toBe(false);
    }
  });

  it('reads text in parts without cutting a character', () => {
    const bytes = Buffer.from('ab😀cd');
    expect(readFileText(bytes, { maxChars: 3 })).toEqual({
      text: 'ab😀',
      offset: 0,
      totalChars: 6,
      nextOffset: 4,
      lossy: false,
    });
    expect(readFileText(bytes, { offset: 3 }).text).toBe('😀cd');
    expect(readFileText(bytes, { offset: 99 })).toMatchObject({ text: '', nextOffset: null });
    expect(readFileText(Uint8Array.from([97, 255, 98]))).toMatchObject({
      text: 'a\uFFFDb',
      lossy: true,
    });
    expect(() => readFileText(bytes, { offset: -1 })).toThrow(/offset/);
    expect(() => readFileText(bytes, { maxChars: 0 })).toThrow(/max_chars/);
  });
});
