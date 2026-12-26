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
import { SqliteMemoryStore } from '@unisoul-ai/memory';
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
    expect(json('export', '--vault', 'vault')).toEqual({ exported: 3, files: 0 });
    const file = join(root, 'vault', 'projects', 'synthetic-project', task.id + '.md');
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
    const name = join('projects', 'synthetic-project', task.id + '.md');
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
    const name = join('knowledge', note.id + '.md');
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
    expect(json('export', '--vault', vault)).toEqual({ exported: 0, files: 0 });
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
    expect(json('export', '--vault', vault)).toEqual({ exported: 0, files: 0 });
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
      cite: [],
      files: { add: [], restore: [], archive: [], unarchive: [], unchanged: [] },
      notes: [],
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
    const file = join(root, 'vault', 'knowledge', note.id + '.md');
    const edited = readFileSync(file, 'utf8').replace('title: Original', 'title: Edited');
    writeFileSync(file, edited);
    writeFileSync(
      join(root, 'vault', 'new.md'),
      '---\ntype: note\ntitle: Fixture\n---\nLocal text',
    );
    const before = readFileSync(db);
    expect(json('import', '--vault', 'vault').update).toEqual([join('knowledge', note.id + '.md')]);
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
      update: [join('knowledge', note.id + '.md')],
    });
    const updated = json('show', note.id, '--history');
    expect(updated.record).toMatchObject({ title: 'Edited', revision: 3 });
    expect(updated.revisions[0]).toMatchObject({ reason: 'Import edit' });
  });

  describe('with task statuses a project defines', () => {
    const status = (key: string, category: string) => ({ key, label: key, category });
    const LEAD = [status('not_contacted', 'todo'), status('booked', 'done')];

    /** A project with LEAD statuses and one task in it, exported to `vault`. */
    async function seed(statuses: unknown = LEAD) {
      const store = new SqliteMemoryStore({ path: db });
      const create = async (change: Record<string, unknown>) =>
        (await store.commitChange({ change: { kind: 'create', ...change } as never })).record;
      const project = await create({ type: 'project', title: 'Leads', fields: { statuses } });
      const task = await create({ type: 'task', title: 'Acme', parentProjectId: project.id });
      await store.close();
      json('export', '--vault', 'vault');
      const folder = join(root, 'vault', 'projects', 'leads');
      const edit = (id: string, from: string | RegExp, to: string) => {
        const file = join(folder, `${id}.md`);
        const before = readFileSync(file, 'utf8');
        const after = before.replace(from, to);
        expect(after).not.toBe(before);
        writeFileSync(file, after);
      };
      return { project, task, folder, edit };
    }
    const apply = () => run('import', '--vault', 'vault', '--apply', '--reason', 'Vault edit');

    it('checks edited and new tasks against the stored project', async () => {
      const { task, folder, edit } = await seed();
      expect(json('import', '--vault', 'vault').unchanged).toHaveLength(2);
      edit(task.id, 'status: not_contacted', 'status: in_progress');
      expect(run('import', '--vault', 'vault').stderr).toContain('not_contacted, booked, archived');
      edit(task.id, 'status: in_progress', 'status: booked');
      writeFileSync(join(folder, 'new.md'), '---\ntype: task\ntitle: Globex\n---\n');
      expect(apply().status).toBe(0);
      expect(json('show', task.id).record.status).toBe('booked');
      expect(json('search', 'Globex').items[0].status).toBe('not_contacted');
    });

    it('takes a status added to the project in the same import', async () => {
      const { project, task, folder, edit } = await seed();
      edit(
        project.id,
        '    - key: booked',
        '    - key: replied\n      label: Replied\n      category: waiting\n    - key: booked',
      );
      edit(task.id, 'status: not_contacted', 'status: replied');
      // Sorts before the project's own file.
      writeFileSync(join(folder, '0.md'), '---\ntype: task\ntitle: Globex\nstatus: replied\n---\n');
      const applied = apply();
      expect(applied.status, applied.stderr).toBe(0);
      expect(json('show', task.id).record.status).toBe('replied');
      expect(json('search', 'Globex').items[0].status).toBe('replied');
    });

    it('drops a status after the import moves its tasks off it', async () => {
      const { project, task, edit } = await seed();
      edit(project.id, / {4}- key: not_contacted\n.*\n.*\n/, '');
      expect(run('import', '--vault', 'vault').stderr).toContain('booked, archived');
      edit(task.id, 'status: not_contacted', 'status: booked');
      const applied = apply();
      expect(applied.status, applied.stderr).toBe(0);
      expect(json('show', project.id).record.fields.statuses).toHaveLength(1);
      expect(json('show', task.id).record.status).toBe('booked');
    });
  });

  it('moves a task between projects with a new status', async () => {
    const store = new SqliteMemoryStore({ path: db });
    const project = async (title: string, fields = {}) =>
      (await store.commitChange({ change: { kind: 'create', type: 'project', title, fields } }))
        .record.id;
    const leads = await project('Leads', {
      statuses: [{ key: 'new_lead', label: 'New lead', category: 'todo' }],
    });
    const dev = await project('Development');
    await store.close();
    const task = json('add', 'task', 'Acme', '--project', leads).record;
    expect(run('show', leads).status).toBe(0);
    const move = ['link', dev, task.id, '--link-type', 'contains', '--replace-parent'];
    expect(run(...move).stderr).toContain('not_started');
    json(...move, '--status', 'in_progress');
    expect(json('show', task.id).record.status).toBe('in_progress');
  });
});
