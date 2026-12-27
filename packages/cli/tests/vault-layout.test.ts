import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  InMemoryMemoryStore,
  MemoryBlobStore,
  type MemoryCreateChange,
  type MemoryStore,
} from '@unisoul-ai/memory';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportVault, planVault } from '../src/memory-vault.js';
import { distinctNames, portableFilename, slugify } from '../src/vault-io.js';

const actor = { name: 'Importer' };
let root: string;
let vault: string;
let blobs: MemoryBlobStore;
let store: MemoryStore;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'unisoul-layout-'));
  vault = join(root, 'vault');
  blobs = new MemoryBlobStore();
  store = new InMemoryMemoryStore({ blobs });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const create = async (change: Omit<MemoryCreateChange, 'kind'>, into = store) =>
  (await into.commitChange({ change: { kind: 'create', ...change } })).record;
const link = (fromId: string, toId: string, linkType: 'related_to' | 'contains' = 'related_to') =>
  store.commitChange({ change: { kind: 'link', fromId, toId, linkType } });
const plan = (into = store) => planVault(into, vault, 'Import');
async function apply(into = store) {
  const planned = await plan(into);
  await planned.apply(into, actor);
  return planned.summary;
}
const read = (...path: string[]) => readFileSync(join(vault, ...path), 'utf8');
const put = (text: string, ...path: string[]) => writeFileSync(join(vault, ...path), text);
const edit = (from: string | RegExp, to: string, ...path: string[]) => {
  const before = read(...path);
  const after = before.replace(from, to);
  expect(after).not.toBe(before);
  put(after, ...path);
};
interface Manifest {
  format: string;
  version: number;
  files: Array<Record<string, unknown> & { path: string | null; sha256: string }>;
}
const manifest = () => JSON.parse(read('files', 'manifest.json')) as Manifest;
/** Every file under the vault, from its root. */
const tree = (folder = vault, prefix = ''): string[] =>
  readdirSync(folder, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? tree(join(folder, entry.name), `${prefix}${entry.name}/`)
        : [prefix + entry.name],
    )
    .sort();
/** Import a vault that has only its files/ folder. */
const onlyFiles = () => {
  for (const folder of ['knowledge', 'projects']) rmSync(join(vault, folder), { recursive: true });
};

describe('files/', () => {
  const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0, 0xff, 0x0d, 0x0a]);

  it('carries bytes, details and archive state into another workspace', async () => {
    const report = await store.addFile({
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      content: pdf,
      sourceUrl: 'https://example.com/report.pdf',
      title: 'Report',
      summary: 'What we found',
      tags: ['research', 'q3'],
    });
    const old = await store.addFile({ filename: 'old.txt', mimeType: 'text/plain', content: 'a' });
    await store.archiveFile({ fileId: old.file.id, reason: 'Replaced' });
    expect(await exportVault(store, vault)).toEqual({
      exported: 0,
      files: 2,
      external: 0,
      unavailable: [],
    });
    expect(new Uint8Array(readFileSync(join(vault, 'files', 'report.pdf')))).toEqual(pdf);
    expect(manifest()).toMatchObject({ format: 'unisoul-files', version: 1 });
    expect(manifest().files).toContainEqual({
      path: 'report.pdf',
      id: report.file.id,
      sha256: report.file.sha256,
      size_bytes: 8,
      filename: 'report.pdf',
      mime_type: 'application/pdf',
      source_url: 'https://example.com/report.pdf',
      host_provider: 'web',
      title: 'Report',
      summary: 'What we found',
      tags: ['research', 'q3'],
      created_at: report.file.createdAt.toISOString(),
      created_by: 'Agent',
      archived: null,
    });

    const other = new InMemoryMemoryStore();
    expect((await plan(other)).summary.files.add).toHaveLength(2);
    expect((await other.listFiles({ includeArchived: true })).items).toEqual([]);
    expect((await apply(other)).files).toMatchObject({ archive: ['files/old.txt'] });
    const { items } = await other.listFiles({ includeArchived: true });
    const copy = items.find(({ filename }) => filename === 'report.pdf')!;
    const details = ({ file }: { file: typeof copy }) => ({
      ...file,
      id: null,
      createdAt: null,
      createdByName: null,
    });
    expect(details({ file: copy })).toEqual(details(report));
    expect(new Uint8Array((await other.getFileContent(copy.id)).bytes)).toEqual(pdf);
    expect(items.find(({ filename }) => filename === 'old.txt')).toMatchObject({
      archivedAt: expect.any(Date),
      archivedReason: 'Replaced',
    });
    const again = await plan(other);
    expect(again.hasChanges).toBe(false);
    expect(again.summary.files.unchanged).toHaveLength(2);
  });

  it('tells Files that share a name apart, and keeps the name', async () => {
    for (const [filename, content] of [
      ['notes.txt', 'one'],
      ['notes.txt', 'two'],
      ['Notes.TXT', 'three'],
      ['manifest.json', '{}'],
      ['.env:x?', 'four'],
      [`${'漢'.repeat(83)}.txt`, 'five'],
    ] as const) {
      await store.addFile({ filename, mimeType: 'text/plain', content });
    }
    await exportVault(store, vault);
    for (const { path, sha256, filename } of manifest().files) {
      if (/^notes\.txt$/i.test(filename as string)) expect(path).toContain(sha256.slice(0, 8));
    }
    expect(manifest().files.map(({ path }) => path)).toContain('_env_x_');
    const other = new InMemoryMemoryStore();
    await apply(other);
    const contents = async (from: MemoryStore) =>
      Promise.all(
        (await from.listFiles()).items.map(
          async ({ id, filename }) =>
            `${filename}=${Buffer.from((await from.getFileContent(id)).bytes).toString()}`,
        ),
      ).then((all) => all.sort());
    expect(await contents(other)).toEqual(await contents(store));
  });

  it('refuses content that does not match its sha256, and writes nothing', async () => {
    await store.addFile({ filename: 'a.txt', mimeType: 'text/plain', content: 'a' });
    await store.addFile({ filename: 'b.txt', mimeType: 'text/plain', content: 'b' });
    await exportVault(store, vault);
    put('changed', 'files', 'b.txt');
    const other = new InMemoryMemoryStore();
    for (const into of [store, other]) {
      await expect(plan(into)).rejects.toThrow(/"files\/b\.txt".*does not match the sha256/);
    }
    expect((await other.listFiles()).items).toEqual([]);
  });

  it('checks the content again when it applies', async () => {
    await store.addFile({ filename: 'a.txt', mimeType: 'text/plain', content: 'a' });
    await exportVault(store, vault);
    const other = new InMemoryMemoryStore();
    const planned = await plan(other);
    put('changed', 'files', 'a.txt');
    await expect(planned.apply(other, actor)).rejects.toThrow('does not match the sha256');
    expect((await other.listFiles()).items).toEqual([]);
  });

  it('never changes a File the workspace has', async () => {
    const { file } = await store.addFile({
      filename: 'a.txt',
      mimeType: 'text/plain',
      content: 'a',
      title: 'Mine',
    });
    await exportVault(store, vault);
    edit('"Mine"', '"Theirs"', 'files', 'manifest.json');
    edit('"mime_type": "text/plain"', '"mime_type": "text/csv"', 'files', 'manifest.json');
    const summary = await apply();
    expect(summary.files.unchanged).toEqual(['files/a.txt']);
    expect(summary.notes).toEqual([expect.stringContaining('which it keeps')]);
    expect(await store.getFile(file.id)).toEqual(file);
    expect((await store.listFiles()).items).toHaveLength(1);
  });

  it('restores archive state on a File it has, both ways', async () => {
    const { file } = await store.addFile({
      filename: 'a.txt',
      mimeType: 'text/plain',
      content: 'a',
    });
    await store.archiveFile({ fileId: file.id, reason: 'Old' });
    await exportVault(store, vault);
    await store.unarchiveFile({ fileId: file.id });
    expect((await apply()).files.archive).toEqual(['files/a.txt']);
    expect(await store.getFile(file.id)).toMatchObject({ archivedReason: 'Old' });
    const files = manifest();
    files.files[0]!.archived = null;
    put(JSON.stringify(files), 'files', 'manifest.json');
    expect((await apply()).files.unarchive).toEqual(['files/a.txt']);
    expect(await store.getFile(file.id)).toEqual(file);
  });

  it('exports details when content is lost, and repairs it from a vault that has it', async () => {
    const { file } = await store.addFile({
      filename: 'a.txt',
      mimeType: 'text/plain',
      content: 'a',
    });
    await exportVault(store, vault);
    blobs.delete({ workspaceId: file.workspaceId, sha256: file.sha256! });
    const damaged = join(root, 'damaged');
    expect(await exportVault(store, damaged)).toMatchObject({ files: 0, unavailable: ['a.txt'] });
    expect((await planVault(store, damaged, 'x')).summary.notes[0]).toContain('missing');
    const other = await planVault(new InMemoryMemoryStore(), damaged, 'x');
    expect(other).toMatchObject({ hasChanges: false, summary: { files: { add: [] } } });
    expect((await apply()).files.restore).toEqual(['files/a.txt']);
    expect(Buffer.from((await store.getFileContent(file.id)).bytes).toString()).toBe('a');
    expect(await store.getFile(file.id)).toEqual(file);
  });

  it('refuses paths outside files/, links, secrets and bad manifests', async () => {
    await store.addFile({ filename: 'a.txt', mimeType: 'text/plain', content: 'a' });
    await exportVault(store, vault);
    writeFileSync(join(root, 'outside.txt'), 'a');
    const original = read('files', 'manifest.json');
    const other = new InMemoryMemoryStore();
    for (const path of ['../../outside.txt', '/etc/hosts', '..', 'manifest.json', 'x\\y', '']) {
      const files = manifest();
      files.files[0]!.path = path;
      put(JSON.stringify(files), 'files', 'manifest.json');
      await expect(plan(other)).rejects.toThrow('not a plain file name');
      put(original, 'files', 'manifest.json');
    }
    for (const text of ['{', '{}', original.replace('"version": 1', '"version": 3')]) {
      put(text, 'files', 'manifest.json');
      await expect(plan(other)).rejects.toThrow('manifest.json');
    }
    put(original, 'files', 'manifest.json');
    rmSync(join(vault, 'files', 'a.txt'));
    await expect(plan(other)).rejects.toThrow('The file is missing');
    // The workspace it came from still has the File, so nothing is lost.
    expect((await plan()).summary.files.unchanged).toEqual(['files/a.txt']);
    symlinkSync(join(root, 'outside.txt'), join(vault, 'files', 'a.txt'));
    await expect(plan(other)).rejects.toThrow('a.txt');
  });

  it('says which files it leaves alone', async () => {
    await exportVault(store, vault);
    put('dropped in', 'files', 'new.txt');
    expect((await plan()).summary.notes).toEqual(['files/new.txt: ignored, not in manifest.json.']);
  });
});

describe('citations', () => {
  async function seed() {
    const cited = (
      await store.addFile({ filename: 'cited.txt', mimeType: 'text/plain', content: 'cited' })
    ).file;
    const named = (
      await store.addFile({ filename: 'named.txt', mimeType: 'text/plain', content: 'named' })
    ).file;
    const source = await create({ type: 'source', title: 'Src', fields: { file_id: named.id } });
    const page = await create({ type: 'note', title: 'Page' });
    await store.citeFile({ recordId: page.id, fileId: cited.id, reason: 'p. 12' });
    return { cited, named, source, page };
  }

  it('round trips them, and adds back one that is gone', async () => {
    const { cited, source, page } = await seed();
    await exportVault(store, vault);
    expect(read('knowledge', `${page.id}.md`)).toContain('path: files/cited.txt');
    const before = [await store.listRecordFiles(page.id), await store.listRecordFiles(source.id)];
    const same = await plan();
    expect(same).toMatchObject({ hasChanges: false, summary: { cite: [], notes: [] } });
    await store.unciteFile({ recordId: page.id, fileId: cited.id, reason: 'Oops' });
    expect((await apply()).cite).toEqual([
      `${join('knowledge', `${page.id}.md`)} -> files/cited.txt`,
    ]);
    const after = await store.listRecordFiles(page.id);
    expect(after).toMatchObject([{ file: before[0]![0]!.file, citation: { reason: 'p. 12' } }]);
    expect(await store.listRecordFiles(source.id)).toEqual(before[1]);
    expect((await store.getRecord(page.id)).record.revision).toBe(1);
  });

  it('points new records at the Files of the workspace they are imported into', async () => {
    const { cited, named, source, page } = await seed();
    // Both ways a File can already have another state: archived in the vault, and known here.
    await store.archiveFile({ fileId: cited.id, reason: 'Old' });
    await exportVault(store, vault);
    for (const { id } of [source, page]) {
      const file = ['knowledge', `${id}.md`];
      // Without the exported metadata these are new records.
      edit(/^id: .*\nref: .*\nrevision: .*\n/m, '', ...file);
      edit(/^aliases:\n(?: .*\n)*/m, '', ...file);
      edit(/^links: .*\n/m, '', ...file);
    }
    const other = new InMemoryMemoryStore();
    const known = await other.addFile({
      filename: 'here.txt',
      mimeType: 'text/plain',
      content: 'named',
    });
    const summary = await apply(other);
    expect(summary).toMatchObject({ files: { add: ['files/cited.txt'] } });
    expect(summary.create).toHaveLength(2);
    const { items } = await other.search({});
    const find = (title: string) => items.find(({ record }) => record.title === title)!.record;
    expect(find('Src').fields.file_id).toBe(known.file.id);
    expect(known.file.id).not.toBe(named.id);
    expect(await other.listRecordFiles(find('Src').id)).toMatchObject([
      { citation: { origin: 'source_field' }, file: { filename: 'here.txt' } },
    ]);
    expect(await other.listRecordFiles(find('Page').id)).toMatchObject([
      { citation: { origin: 'cited', reason: 'p. 12' }, file: { archivedReason: 'Old' } },
    ]);
  });

  it('gives a source the id of a File the same import adds', async () => {
    const { named } = await seed();
    await exportVault(store, vault);
    rmSync(join(vault, 'knowledge'), { recursive: true });
    mkdirSync(join(vault, 'knowledge'));
    put(
      `---\ntype: source\ntitle: New\nfields:\n  file_id: ${named.id}\nfiles:\n  - path: files/cited.txt\n---\n`,
      'knowledge',
      'new.md',
    );
    const other = new InMemoryMemoryStore();
    await apply(other);
    const { record } = (await other.search({})).items[0]!;
    const files = await other.listRecordFiles(record.id);
    expect(files.map(({ file }) => file.filename).sort()).toEqual(['cited.txt', 'named.txt']);
    expect(files.map(({ file }) => file.id)).toContain(record.fields.file_id);
    expect(record.fields.file_id).not.toBe(named.id);
  });

  it('refuses unknown Files before writing, and notes citations it cannot add', async () => {
    const { cited, page } = await seed();
    await exportVault(store, vault);
    put(
      `---\ntype: note\ntitle: New\nfiles:\n  - path: files/nope.txt\n---\n`,
      'knowledge',
      'new.md',
    );
    await expect(plan()).rejects.toThrow('not in the vault or the workspace');
    put(
      `---\ntype: source\ntitle: New\nfields:\n  file_id: 00000000-0000-4000-8000-000000000000\n---\n`,
      'knowledge',
      'new.md',
    );
    await expect(plan()).rejects.toThrow('fields.file_id names a File that is not');
    rmSync(join(vault, 'knowledge', 'new.md'));
    await store.unciteFile({ recordId: page.id, fileId: cited.id, reason: 'Gone' });
    await store.archiveFile({ fileId: cited.id, reason: 'Old' });
    const files = manifest();
    files.files.find(({ path }) => path === 'cited.txt')!.archived = {
      at: '',
      by: null,
      reason: null,
    };
    put(JSON.stringify(files), 'files', 'manifest.json');
    expect(await plan()).toMatchObject({
      hasChanges: false,
      summary: { cite: [], notes: [expect.stringContaining('the File is archived')] },
    });
  });
});

describe('external Files', () => {
  const DRIVE = 'https://drive.google.com/file/d/1aBcD/view?usp=sharing';
  async function seed() {
    const deck = (
      await store.linkFile({
        filename: 'Deck',
        sourceUrl: DRIVE,
        hostLocation: 'Shared Drive / Decks',
        externalId: '1aBcD',
        title: 'Deck',
        tags: ['sales'],
      })
    ).file;
    const local = (await store.linkFile({ filename: 'deck.key', hostLocation: '~/deck.key' })).file;
    const upload = (
      await store.addFile({
        filename: 'notes.txt',
        mimeType: 'text/plain',
        content: 'notes',
        hostProvider: 'dropbox',
        hostLocation: 'Team / Notes',
      })
    ).file;
    const page = await create({ type: 'note', title: 'Page' });
    await store.citeFile({ recordId: page.id, fileId: deck.id, reason: 'slide 3' });
    await store.citeFile({ recordId: page.id, fileId: local.id });
    const source = await create({ type: 'source', title: 'Src', fields: { file_id: local.id } });
    return { deck, local, upload, page, source };
  }

  it('are listed in the manifest, without a file', async () => {
    const { deck, local, upload } = await seed();
    expect(await exportVault(store, vault)).toMatchObject({ files: 1, external: 2 });
    expect(readdirSync(join(vault, 'files')).sort()).toEqual(['manifest.json', 'notes.txt']);
    expect(manifest().version).toBe(2);
    const entry = (id: string) => manifest().files.find((file) => file.id === id);
    expect(entry(deck.id)).toEqual({
      path: null,
      id: deck.id,
      storage_kind: 'external',
      sha256: null,
      size_bytes: null,
      filename: 'Deck',
      mime_type: 'application/octet-stream',
      source_url: DRIVE,
      host_provider: 'google_drive',
      host_location: 'Shared Drive / Decks',
      external_id: '1aBcD',
      title: 'Deck',
      summary: null,
      tags: ['sales'],
      created_at: deck.createdAt.toISOString(),
      created_by: 'Agent',
      archived: null,
    });
    expect(entry(local.id)).toMatchObject({ source_url: null, host_location: '~/deck.key' });
    expect(entry(upload.id)).toMatchObject({
      host_provider: 'dropbox',
      host_location: 'Team / Notes',
    });
    expect(entry(upload.id)).not.toHaveProperty('storage_kind');
    expect(entry(upload.id)).not.toHaveProperty('external_id');
  });

  it('round trip with their citations and archive state', async () => {
    const { deck, local, page } = await seed();
    await exportVault(store, vault);
    expect(await plan()).toMatchObject({ hasChanges: false, summary: { cite: [], notes: [] } });
    for (const fileId of [deck.id, local.id]) {
      await store.unciteFile({ recordId: page.id, fileId, reason: 'Oops' });
    }
    await store.archiveFile({ fileId: deck.id, reason: 'Old' });
    const summary = await apply();
    expect(summary.files).toMatchObject({ add: [], unarchive: ['Deck (external)'] });
    expect(summary.cite).toHaveLength(2);
    expect(await store.listRecordFiles(page.id)).toMatchObject([
      { file: { id: deck.id, archivedAt: null }, citation: { reason: 'slide 3' } },
      { file: { id: local.id } },
    ]);
  });

  it('reach another workspace once, by address or by name and place', async () => {
    const { deck, local, page, source } = await seed();
    await store.archiveFile({ fileId: deck.id, reason: 'Replaced' });
    await exportVault(store, vault);
    for (const { id } of [page, source]) {
      const file = ['knowledge', `${id}.md`];
      edit(/^id: .*\nref: .*\nrevision: .*\n/m, '', ...file);
      edit(/^aliases:\n(?: .*\n)*/m, '', ...file);
      edit(/^links: .*\n/m, '', ...file);
    }
    const other = new InMemoryMemoryStore();
    // The same address in another form, so the import must use this File.
    const known = await other.linkFile({
      filename: 'Known',
      sourceUrl: 'https://DRIVE.google.com/file/d/1aBcD/view/?usp=sharing#p2',
    });
    const summary = await apply(other);
    expect(summary.files.add.sort()).toEqual(['deck.key (external)', 'files/notes.txt']);
    expect(summary.files.archive).toEqual(['Deck (external)']);
    const { items } = await other.search({});
    const find = (title: string) => items.find(({ record }) => record.title === title)!.record;
    const cited = await other.listRecordFiles(find('Page').id);
    expect(cited.map(({ file }) => file.filename).sort()).toEqual(['Known', 'deck.key']);
    expect(cited.find(({ file }) => file.id === known.file.id)).toMatchObject({
      citation: { reason: 'slide 3' },
      file: { archivedReason: 'Replaced' },
    });
    const copy = cited.find(({ file }) => file.filename === 'deck.key')!.file;
    expect(copy.id).not.toBe(local.id);
    expect(find('Src').fields.file_id).toBe(copy.id);
    // A second import has nothing left to add, the location-only File included.
    onlyFiles();
    expect(await plan(other)).toMatchObject({ hasChanges: false });
  });

  it('refuses entries that are half uploaded, invalid or repeated', async () => {
    await store.linkFile({ filename: 'Deck', sourceUrl: DRIVE });
    await exportVault(store, vault);
    onlyFiles();
    const good = manifest();
    const [file] = good.files;
    const cases: Array<[Array<Record<string, unknown>>, string]> = [
      [[{ ...file, sha256: 'a'.repeat(64) }], 'must be null'],
      [[{ ...file, path: 'x.txt' }], 'must be null'],
      [[{ ...file, storage_kind: 'linked' }], 'storage_kind'],
      [[{ ...file, storage_kind: undefined }], 'needs its sha256'],
      [[{ ...file, source_url: 'ftp://example.com/x' }], 'http(s)'],
      [[{ ...file, source_url: null }], 'host_location'],
      [
        [file!, { ...file, id: '00000000-0000-4000-8000-000000000001', source_url: `${DRIVE}#x` }],
        'repeats',
      ],
    ];
    const other = new InMemoryMemoryStore();
    for (const [files, message] of cases) {
      put(JSON.stringify({ ...good, files }), 'files', 'manifest.json');
      await expect(plan(other)).rejects.toThrow(message);
    }
    put(JSON.stringify({ ...good, version: 3 }), 'files', 'manifest.json');
    await expect(plan(other)).rejects.toThrow('not 1 or 2');
  });

  it('do not change how a version 1 manifest imports', async () => {
    const { file } = await store.addFile({
      filename: 'old.txt',
      mimeType: 'text/plain',
      content: 'old',
      sourceUrl: 'https://github.com/unisoul-ai/unisoul',
      hostLocation: 'docs',
    });
    await exportVault(store, vault);
    onlyFiles();
    const old = manifest();
    expect(old.version).toBe(1);
    // As the CLI wrote it before Files had hosting details.
    for (const key of ['host_provider', 'host_location']) delete old.files[0]![key];
    put(JSON.stringify(old), 'files', 'manifest.json');
    // What the old vault does not say is not a difference.
    expect(await plan()).toMatchObject({ hasChanges: false, summary: { notes: [] } });
    const other = new InMemoryMemoryStore();
    await apply(other);
    expect((await other.listFiles()).items).toMatchObject([
      { storageKind: 'uploaded', sha256: file.sha256, hostProvider: 'github', hostLocation: null },
    ]);
    expect(await plan(other)).toMatchObject({ hasChanges: false, summary: { notes: [] } });
  });
});

describe('knowledge/ and projects/', () => {
  async function seed() {
    const hub = await create({
      type: 'note',
      title: 'Acme: the company',
      body: 'All of [[Price]]',
    });
    await store.addHub({ id: hub.id, slug: 'acme' });
    const page = await create({
      type: 'concept',
      title: 'Pricing',
      aliases: ['Price', 'Price list'],
      tags: ['money'],
      body: 'See [[Acme: the company|us]] and `[[code]]`.',
    });
    await link(hub.id, page.id);
    const project = await create({ type: 'project', title: 'Launch Café', key: 'LAU' });
    const inside = (type: 'task' | 'note' | 'decision' | 'person', title: string) =>
      create({ type, title, parentProjectId: project.id });
    const task = await inside('task', 'Ship');
    const note = await inside('note', 'Minutes');
    const decision = await inside('decision', 'Go');
    const person = await inside('person', 'Kim');
    const loose = await create({ type: 'task', title: 'Loose' });
    const sprint = await store.createSprint({
      projectId: project.id,
      name: 'Phase one',
      goal: 'Go live',
      startsOn: '2026-01-01',
    });
    await store.assignSprint({ taskIds: [task.id], sprintId: sprint.id });
    await store.createSprint({ name: 'Everyone' });
    return { hub, page, project, task, note, decision, person, loose, sprint };
  }

  it('puts every record in one place, by its space', async () => {
    const { hub, page, project, task, note, decision, person, loose } = await seed();
    const twin = await create({ type: 'project', title: 'launch cafe' });
    const symbols = await create({ type: 'project', title: '!!!' });
    const sprints = await create({ type: 'project', title: 'Sprints' });
    await create({ type: 'task', title: 'Old', parentProjectId: symbols.id }).then(({ id }) =>
      store.commitChange({ change: { kind: 'archive', id, reason: 'Done' } }),
    );
    const { exported } = await exportVault(store, vault);
    const launch = `projects/launch-cafe-${project.id.slice(0, 8)}`;
    const files = tree();
    expect(files).toEqual(
      expect.arrayContaining([
        'files/manifest.json',
        'knowledge/acme/index.md',
        ...[hub, page, person].map(({ id }) => `knowledge/${id}.md`),
        ...[project, task, note, decision].map(({ id }) => `${launch}/${id}.md`),
        `${launch}/sprints/phase-one.md`,
        `projects/launch-cafe-${twin.id.slice(0, 8)}/${twin.id}.md`,
        `projects/${symbols.id.slice(0, 8)}/${symbols.id}.md`,
        `projects/sprints-${sprints.id.slice(0, 8)}/${sprints.id}.md`,
        `projects/${loose.id}.md`,
        'projects/sprints/everyone.md',
      ]),
    );
    // The records, plus the manifest, one index and two sprints.
    expect(files).toHaveLength(exported + 4);
    expect((await store.search({ includeArchived: true, limit: 100 })).items).toHaveLength(
      exported,
    );
  });

  it('writes an index for each hub, linked to the pages', async () => {
    const { hub, page } = await seed();
    await exportVault(store, vault);
    const index = read('knowledge', 'acme', 'index.md');
    expect(index).toMatch(/^# Acme: the company\n/);
    expect(index).toContain('## Concepts (1)');
    expect(index).toContain(`- [Pricing](../${page.id}.md)`);
    expect(index).toContain('### money (1)');
    expect(index).toContain(`[Hub page](../${hub.id}.md)`);
    expect(existsSync(join(vault, 'knowledge', 'acme', `../${page.id}.md`))).toBe(true);
    put('edited', 'knowledge', 'acme', 'index.md');
    expect((await plan()).hasChanges).toBe(false);
  });

  it('writes aliases and wikilinks, and reads aliases back', async () => {
    const { hub, page } = await seed();
    await exportVault(store, vault);
    const file = ['knowledge', `${page.id}.md`];
    expect(read(...file)).toMatch(/aliases:\n {2}- "#2"\n {2}- Price\n {2}- Price list\n/);
    expect(read(...file)).toContain('See [[Acme: the company|us]] and `[[code]]`.');
    expect(read('knowledge', `${hub.id}.md`)).toContain('All of [[Price]]');
    const same = await plan();
    expect(same.hasChanges).toBe(false);
    expect(same.summary).toMatchObject({ create: [], update: [], notes: [] });

    edit('  - Price list\n', '  - Tariff\n', ...file);
    expect((await apply()).update).toEqual([join(...file)]);
    expect((await store.getRecord(page.id)).record).toMatchObject({
      aliases: ['Price', 'Tariff'],
      revision: 2,
      title: 'Pricing',
    });
  });

  it('keeps an alias that is the same as the ref', async () => {
    const note = await create({ type: 'note', title: 'One', aliases: ['#1', 'Uno'] });
    expect(note.ref).toBe('#1');
    await exportVault(store, vault);
    expect((await plan()).hasChanges).toBe(false);
  });

  it('edits and adds records in both folders', async () => {
    const { project, task, sprint } = await seed();
    await exportVault(store, vault);
    const folder = ['projects', 'launch-cafe'];
    edit('title: Ship', 'title: Ship it', ...folder, `${task.id}.md`);
    edit('goal: Go live', 'goal: Go live twice', ...folder, 'sprints', 'phase-one.md');
    put('---\ntype: decision\ntitle: Inside\n---\nWhy', ...folder, 'new.md');
    put('---\ntype: note\ntitle: Page\naliases: [Leaf]\n---\nText', 'knowledge', 'new.md');
    const summary = await apply();
    expect(summary.create).toEqual([join('knowledge', 'new.md'), join(...folder, 'new.md')]);
    expect(summary.update).toHaveLength(2);
    expect((await store.getRecord(task.id)).record.title).toBe('Ship it');
    expect((await store.getSprint({ sprintId: sprint.id })).sprint.goal).toBe('Go live twice');
    const { items } = await store.search({ projectId: project.id, type: 'decision' });
    expect(items.map(({ record }) => record.title).sort()).toEqual(['Go', 'Inside']);
    const [page] = (await store.search({ query: 'Page' })).items;
    expect(page!.record).toMatchObject({ title: 'Page', aliases: ['Leaf'] });
  });

  it('finds the project of a folder when the project is itself Knowledge', async () => {
    const { project } = await seed();
    await store.addHub({ id: project.id });
    await exportVault(store, vault);
    expect(tree()).toContain(`knowledge/${project.id}.md`);
    expect(tree()).toContain('knowledge/launch-cafe/index.md');
    put('---\ntype: task\ntitle: More\n---\n', 'projects', 'launch-cafe', 'new.md');
    await apply();
    const { items } = await store.search({ projectId: project.id, type: 'task' });
    expect(items.map(({ record }) => record.title).sort()).toEqual(['More', 'Ship']);
  });

  it('refuses what it would misplace or cannot write', async () => {
    const { task, hub } = await seed();
    await exportVault(store, vault);
    const refuse = async (message: string, text: string, ...path: string[]) => {
      const before = existsSync(join(vault, ...path)) ? read(...path) : null;
      put(text, ...path);
      await expect(plan()).rejects.toThrow(message);
      if (before === null) rmSync(join(vault, ...path));
      else put(before, ...path);
    };
    await refuse('belongs in projects/', '---\ntype: task\ntitle: T\n---\n', 'knowledge', 'n.md');
    await refuse('belongs in knowledge/', '---\ntype: note\ntitle: N\n---\n', 'projects', 'n.md');
    const taskFile = ['projects', 'launch-cafe', `${task.id}.md`];
    await refuse('hub and sprint', read(...taskFile).replace(/^sprint: .*\n/m, ''), ...taskFile);
    const hubFile = ['knowledge', `${hub.id}.md`];
    await refuse('hub and sprint', read(...hubFile).replace('slug: acme', 'slug: x'), ...hubFile);
    const sprintFile = ['projects', 'launch-cafe', 'sprints', 'phase-one.md'];
    const sprint = read(...sprintFile);
    await refuse('read-only', sprint.replace('status: planned', 'status: active'), ...sprintFile);
    await refuse('cannot create sprints', sprint.replace(/^id: .*\n/m, ''), ...sprintFile);
    mkdirSync(join(vault, 'projects', 'empty'));
    await refuse('need a record', '---\ntype: task\ntitle: T\n---\n', 'projects', 'empty', 'n.md');
    put('---\ntype: note\ntitle: N\n---\n', 'knowledge', 'acme', 'n.md');
    expect((await plan()).summary.notes).toEqual([expect.stringContaining('knowledge/acme/n.md')]);
  });

  it('keeps records whose space a store does not say in other/', async () => {
    const note = await create({ type: 'note', title: 'Somewhere', aliases: ['S'] });
    const real = store.getRecord.bind(store);
    store.getRecord = async (...args) => {
      const found = await real(...args);
      delete found.space;
      return found;
    };
    await exportVault(store, vault);
    expect(tree()).toContain(`other/${note.id}.md`);
    expect((await plan()).summary.unchanged).toEqual([join('other', `${note.id}.md`)]);
  });
});

describe('a vault from before the three folders', () => {
  /** A record as 0.3.4 to 0.3.6 exported it. */
  async function legacy(id: string, folder: string) {
    const { record, linksIn, linksOut } = await store.getRecord(id);
    const links = [
      ...linksIn.map((l) => ['in', l.linkType, l.other.id] as const),
      ...linksOut.map((l) => ['out', l.linkType, l.other.id] as const),
    ];
    const list = links.map(([d, t, i]) => `\n  - direction: ${d}\n    type: ${t}\n    id: ${i}`);
    const footer = links.length
      ? `\n\n<!-- unisoul:links -->\n${links.map(([, , i]) => `- [[${i}]]\n`).join('')}`
      : '';
    mkdirSync(join(vault, folder), { recursive: true });
    put(
      `---\nid: ${id}\nref: "${record.ref}"\nrevision: ${record.revision}\ntype: ${record.type}\n` +
        `title: ${record.title}\nstatus: ${record.status}\ntags: []\naliases:\n  - "${record.ref}"\n` +
        `fields: ${JSON.stringify(record.fields)}\nlinks:${list.join('') || ' []'}\n---\n${record.body}${footer}`,
      folder,
      `${id}.md`,
    );
    return join(folder, `${id}.md`);
  }

  it('still imports, keeps aliases and citations, and can sit next to the new folders', async () => {
    const { file } = await store.addFile({
      filename: 'a.txt',
      mimeType: 'text/plain',
      content: 'a',
    });
    const project = await create({ type: 'project', title: 'Launch' });
    const task = await create({ type: 'task', title: 'Ship', parentProjectId: project.id });
    const note = await create({ type: 'note', title: 'Page', body: 'Text', aliases: ['Leaf'] });
    const source = await create({ type: 'source', title: 'Src', fields: { file_id: file.id } });
    await store.citeFile({ recordId: note.id, fileId: file.id });
    const folder = `project-${project.id}`;
    const paths = [
      await legacy(note.id, '.'),
      await legacy(source.id, '.'),
      await legacy(project.id, folder),
      await legacy(task.id, folder),
    ];
    const same = await plan();
    expect(same.hasChanges).toBe(false);
    expect(same.summary).toMatchObject({ create: [], update: [], cite: [], notes: [] });
    expect(same.summary.unchanged.sort()).toEqual(paths.sort());

    edit('title: Page', 'title: Edited', `${note.id}.md`);
    put('---\ntype: task\ntitle: More\n---\n', folder, 'new.md');
    mkdirSync(join(vault, 'knowledge'));
    put('---\ntype: concept\ntitle: Idea\n---\n', 'knowledge', 'new.md');
    const summary = await apply();
    expect(summary).toMatchObject({
      update: [`${note.id}.md`],
      create: expect.arrayContaining([join(folder, 'new.md'), join('knowledge', 'new.md')]),
    });
    const edited = await store.getRecord(note.id);
    expect(edited.record).toMatchObject({ title: 'Edited', revision: 2, aliases: ['Leaf'] });
    expect(edited.files).toHaveLength(1);
    const { items } = await store.search({ projectId: project.id });
    expect(items.map(({ record }) => record.title).sort()).toEqual(['More', 'Ship']);

    // Stale now, so another edit is refused, and so is the same record in both layouts.
    edit('title: Edited', 'title: Again', `${note.id}.md`);
    await expect(plan()).rejects.toMatchObject({ code: 'revision_conflict' });
    edit('title: Again', 'title: Edited', `${note.id}.md`);
    put(read(`${note.id}.md`), 'knowledge', `${note.id}.md`);
    await expect(plan()).rejects.toThrow('Duplicate vault record ID');
  });

  it('keeps its aliases read-only', async () => {
    const note = await create({ type: 'note', title: 'Page' });
    await legacy(note.id, '.');
    edit('  - "#1"\n', '  - "#1"\n  - Leaf\n', `${note.id}.md`);
    await expect(plan()).rejects.toThrow('aliases and links are read-only');
  });
});

describe('names', () => {
  it('are safe on every common file system and do not depend on order', () => {
    expect(portableFilename('CON.txt')).toBe('_CON.txt');
    expect(portableFilename('a/b\\c.txt')).toBe('a_b_c.txt');
    expect(portableFilename('x. ')).toBe('x_');
    expect(Buffer.byteLength(portableFilename(`${'é'.repeat(125)}.md`))).toBeLessThan(190);
    expect(slugify('  Ünïted — Wörk! ')).toBe('united-work');
    expect(slugify('漢字')).toBe('漢字');
    const items = [
      { id: '1', name: 'a', suffix: 'aaaaaaaa1' },
      { id: '2', name: 'A', suffix: 'aaaaaaaa2' },
      { id: '3', name: 'a-aaaaaaaa', suffix: 'cccccccc3' },
    ];
    const names = distinctNames(items);
    expect(Object.fromEntries(names)).toEqual({
      1: 'a-aaaaaaaa1',
      2: 'A-aaaaaaaa2',
      3: 'a-aaaaaaaa',
    });
    expect(distinctNames([...items].reverse())).toEqual(names);
  });
});

it('imports a vault that has only files/', async () => {
  await store.addFile({ filename: 'a.txt', mimeType: 'text/plain', content: 'a' });
  await create({ type: 'note', title: 'Not copied' });
  await exportVault(store, vault);
  onlyFiles();
  const other = new InMemoryMemoryStore();
  await apply(other);
  expect((await other.listFiles()).items).toHaveLength(1);
});
