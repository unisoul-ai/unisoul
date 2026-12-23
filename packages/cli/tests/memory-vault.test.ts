import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
let root: string;
let db: string;

beforeEach(() => {
  root = mkdtempSync(join(realpathSync(tmpdir()), 'unisoul-vault-'));
  db = join(root, 'synthetic.db');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(...args: string[]) {
  const result = spawnSync(process.execPath, [bin, 'memory', ...args, '--db', db, '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  expect(result.error).toBeUndefined();
  return result;
}

function json(...args: string[]) {
  const result = run(...args);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

describe('memory vault through the CLI executable', () => {
  it.skipIf(process.platform !== 'linux' || process.getuid?.() === 0)(
    'reports a read-only WAL directory without retrying or leaving files',
    () => {
      json('add', 'note', 'Synthetic note');
      const before = readFileSync(db);
      const filesBefore = readdirSync(root);
      chmodSync(root, 0o500);
      try {
        const result = run('export', '--vault', 'vault');
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr.trim().split('\n')).toEqual([
          expect.stringContaining('Cannot open the memory database in read-only mode.'),
        ]);
        expect(readdirSync(root)).toEqual(filesBefore);
        expect(readFileSync(db)).toEqual(before);
      } finally {
        chmodSync(root, 0o700);
      }
    },
  );

  it('exports by project with literal content and reimports without new revisions', () => {
    const project = json('add', 'project', 'Synthetic project').record;
    const task = json(
      'add',
      'task',
      'Synthetic task',
      '--project',
      project.id,
      '--body',
      'Two lines\nwith [[existing wikilink]].',
      '--tag',
      'test',
      '--priority',
      'high',
    ).record;
    const note = json('add', 'note', 'Archived example').record;
    json('archive', note.id, '--reason', 'Fixture');
    expect(json('export', '--vault', 'vault')).toEqual({ exported: 3 });
    const file = join(root, 'vault', 'project-' + project.id, task.id + '.md');
    const markdown = readFileSync(file, 'utf8');
    expect(markdown).toContain('aliases:');
    expect(markdown).toContain('priority: high');
    expect(markdown).toContain('Two lines\nwith [[existing wikilink]].');
    expect(markdown).toContain('[[' + project.id + ']]');
    const before = json('show', task.id, '--history');
    expect(json('import', '--vault', 'vault')).toMatchObject({
      applied: false,
      create: [],
      update: [],
    });
    expect(
      json('import', '--vault', 'vault', '--apply', '--reason', 'Round trip').unchanged,
    ).toHaveLength(3);
    expect(json('show', task.id, '--history')).toEqual(before);
    expect(run('export', '--vault', 'vault').stderr).toContain('empty vault');
    expect(readFileSync(file, 'utf8')).toBe(markdown);
  });

  it('previews a CRLF vault without changing unchanged records', () => {
    const project = json('add', 'project', 'Synthetic project').record;
    const task = json(
      'add',
      'task',
      'Synthetic task',
      '--project',
      project.id,
      '--body',
      'Two lines\nwith a linked project.',
    ).record;
    json('export', '--vault', 'vault');
    const name = join('project-' + project.id, task.id + '.md');
    const file = join(root, 'vault', name);
    const original = readFileSync(file, 'utf8');
    expect(original).toContain('[[' + project.id + ']]');
    writeFileSync(file, original.replace(/\n/g, '\r\n'));
    const before = json('show', task.id, '--history');
    expect(json('import', '--vault', 'vault')).toMatchObject({
      applied: false,
      create: [],
      update: [],
      unchanged: expect.arrayContaining([name]),
    });
    expect(json('show', task.id, '--history')).toEqual(before);
    const edited = original.replace('with a linked project.', 'with an edited body.');
    writeFileSync(file, edited.replace(/\n/g, '\r\n'));
    expect(json('import', '--vault', 'vault')).toMatchObject({
      applied: false,
      update: [name],
    });
    expect(json('show', task.id, '--history')).toEqual(before);
  });

  it('normalizes CRLF in unlinked records and new files', () => {
    const note = json('add', 'note', 'Unlinked note', '--body', 'First line\nSecond line').record;
    json('export', '--vault', 'vault');
    const name = note.id + '.md';
    const file = join(root, 'vault', name);
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace(/\r?\n/g, '\r\n'));
    writeFileSync(
      join(root, 'vault', 'new.md'),
      '---\r\ntype: note\r\ntitle: New note\r\n---\r\nNew line\r\nSecond line',
    );
    const before = json('show', note.id, '--history');
    expect(json('import', '--vault', 'vault')).toMatchObject({
      applied: false,
      create: ['new.md'],
      update: [],
      unchanged: [name],
    });
    expect(json('import', '--vault', 'vault', '--apply', '--reason', 'New note')).toMatchObject({
      applied: true,
      create: ['new.md'],
      update: [],
      unchanged: [name],
    });
    expect(json('show', note.id, '--history')).toEqual(before);
    expect(json('list').items).toContainEqual(
      expect.objectContaining({ title: 'New note', body: 'New line\nSecond line' }),
    );
  });

  it('permits a symlinked ancestor but still rejects a symlinked vault root', () => {
    const parent = join(root, 'parent');
    const linkedParent = join(root, 'linked-parent');
    mkdirSync(parent);
    symlinkSync(parent, linkedParent, process.platform === 'win32' ? 'junction' : 'dir');
    const vault = join(linkedParent, 'vault');
    expect(json('export', '--vault', vault)).toEqual({ exported: 0 });
    writeFileSync(join(vault, 'new.md'), '---\ntype: note\ntitle: Fixture\n---\nLocal text');
    expect(json('import', '--vault', vault)).toMatchObject({
      applied: false,
      create: ['new.md'],
    });
    const linkedVault = join(root, 'linked-vault');
    symlinkSync(
      join(parent, 'vault'),
      linkedVault,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(run('import', '--vault', linkedVault).stderr).toContain('without symlinks');
    expect(run('export', '--vault', linkedVault).stderr).toContain('without symlinks');
  });

  it('previews without creating a database and skips symlinks', () => {
    const vault = join(root, 'vault');
    expect(json('export', '--vault', vault)).toEqual({ exported: 0 });
    expect(existsSync(db)).toBe(false);
    writeFileSync(join(vault, 'new.md'), '---\ntype: note\ntitle: Fixture\n---\nLocal text');
    writeFileSync(join(root, 'outside.md'), 'Invalid outside file');
    symlinkSync(join(root, 'outside.md'), join(vault, 'outside.md'));
    symlinkSync(root, join(vault, 'project-00000000-0000-0000-0000-000000000000'), 'dir');
    symlinkSync(vault, join(root, 'linked-vault'), 'dir');
    expect(run('import', '--vault', 'linked-vault').stderr).toContain('without symlinks');
    expect(run('export', '--vault', 'linked-vault').stderr).toContain('without symlinks');
    expect(json('import', '--vault', vault)).toEqual({
      applied: false,
      create: ['new.md'],
      update: [],
      unchanged: [],
    });
    expect(existsSync(db)).toBe(false);
    expect(run('import', '--vault', vault, '--apply').stderr).toContain('reason is required');
    expect(existsSync(db)).toBe(false);
    expect(json('import', '--vault', vault, '--apply', '--reason', 'Add fixture').create).toEqual([
      'new.md',
    ]);
    expect(json('list').items[0]).toMatchObject({ title: 'Fixture', body: 'Local text' });
    expect(readFileSync(join(root, 'outside.md'), 'utf8')).toBe('Invalid outside file');
  });

  it('rejects YAML aliases and unknown keys before any writes', () => {
    json('export', '--vault', 'vault');
    const file = join(root, 'vault', 'malformed.md');
    writeFileSync(file, '---\ntype: note\ntitle: &title Example\nstatus: *title\n---\n');
    expect(run('import', '--vault', 'vault', '--apply', '--reason', 'Fixture').status).toBe(2);
    writeFileSync(file, '---\ntype: note\ntitle: Example\nunexpected: value\n---\n');
    expect(run('import', '--vault', 'vault').stderr).toContain(
      'Unrecognized vault front matter field',
    );
    expect(existsSync(db)).toBe(false);
  });

  it('checks revisions before applying a mixed batch and records an update reason', () => {
    const note = json('add', 'note', 'Original').record;
    json('export', '--vault', 'vault');
    const file = join(root, 'vault', note.id + '.md');
    const edited = readFileSync(file, 'utf8').replace('title: Original', 'title: Edited');
    writeFileSync(file, edited);
    writeFileSync(
      join(root, 'vault', 'new.md'),
      '---\ntype: note\ntitle: Fixture\n---\nLocal text',
    );
    const before = readFileSync(db);
    expect(json('import', '--vault', 'vault').update).toEqual([note.id + '.md']);
    expect(readFileSync(db)).toEqual(before);
    json('update', note.id, '--title', 'Concurrent', '--revision', '1', '--reason', 'Another edit');
    expect(run('import', '--vault', 'vault', '--apply', '--reason', 'Stale edit').stderr).toContain(
      'revision_conflict',
    );
    expect(json('list').items).toHaveLength(1);
    expect(json('show', note.id).record).toMatchObject({ title: 'Concurrent', revision: 2 });
    writeFileSync(file, edited.replace('revision: 1', 'revision: 2'));
    expect(json('import', '--vault', 'vault', '--apply', '--reason', 'Import edit')).toMatchObject({
      applied: true,
      create: ['new.md'],
      update: [note.id + '.md'],
    });
    const updated = json('show', note.id, '--history');
    expect(updated.record).toMatchObject({ title: 'Edited', revision: 3 });
    expect(updated.revisions[0]).toMatchObject({ reason: 'Import edit' });
  });
});
