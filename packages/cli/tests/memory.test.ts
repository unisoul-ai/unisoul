import { statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SqliteMemoryStore } from '@unisoul-ai/memory';
import { HELP, memoryDbPath, runCli } from '../src/index.js';

async function workspace() {
  const cwd = await mkdtemp(join(tmpdir(), 'unisoul-cli-memory-'));
  const env = { UNISOUL_HOME: join(cwd, 'home') };
  const run = async (argv: string[]) => {
    let stdout = '';
    let stderr = '';
    const code = await runCli(argv, {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      cwd,
      env,
    });
    return { code, stdout, stderr };
  };
  return { cwd, env, run };
}

const mode = (path: string) => statSync(path).mode & 0o777;

const idOf = (stdout: string) => /([0-9a-f-]{36})/.exec(stdout)![1]!;

describe('unisoul memory', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps memory.db owner-only in $UNISOUL_HOME and --home, and leaves a --db path alone',
    async () => {
      const { cwd, env, run } = await workspace();
      expect((await run(['memory', 'add', 'note', 'Private'])).code).toBe(0);
      expect(mode(env.UNISOUL_HOME)).toBe(0o700);
      expect(mode(join(env.UNISOUL_HOME, 'memory.db'))).toBe(0o600);

      const other = join(cwd, 'other-home');
      expect((await run(['memory', 'add', 'note', 'Private', '--home', other])).code).toBe(0);
      expect(mode(other)).toBe(0o700);
      expect(mode(join(other, 'memory.db'))).toBe(0o600);

      const custom = join(cwd, 'custom');
      await mkdir(custom, { mode: 0o755 });
      await chmod(custom, 0o755);
      const db = join(custom, 'memory.db');
      await writeFile(db, '');
      await chmod(db, 0o644);
      expect((await run(['memory', 'add', 'note', 'Shared', '--db', db])).code).toBe(0);
      expect(mode(custom)).toBe(0o755);
      expect(mode(db)).toBe(0o644);

      // The default ~/.unisoul/memory.db stays owner-only even when $UNISOUL_HOME points elsewhere.
      const fakeHome = join(cwd, 'user-home');
      vi.stubEnv('HOME', fakeHome);
      try {
        const defaultDb = join(fakeHome, '.unisoul', 'memory.db');
        expect((await run(['memory', 'add', 'note', 'Default', '--db', defaultDb])).code).toBe(0);
        expect(mode(join(fakeHome, '.unisoul'))).toBe(0o700);
        expect(mode(defaultDb)).toBe(0o600);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('adds, lists, searches, shows, updates and links records', async () => {
    const { run, env } = await workspace();
    const project = await run(['memory', 'add', 'project', 'Website relaunch', '--tag', 'web']);
    expect(project.code).toBe(0);
    expect(project.stdout).toMatch(
      /^Added project [0-9a-f-]{36} #1 \(revision 1\): Website relaunch/,
    );
    const projectId = idOf(project.stdout);

    const task = await run([
      'memory',
      'add',
      'task',
      'Write',
      'the',
      'launch',
      'post',
      '--project',
      projectId,
      '--priority',
      'high',
      '--assignee',
      'Claude',
      '--body',
      'Draft for the blog.',
    ]);
    expect(task.code).toBe(0);
    const taskId = idOf(task.stdout);

    const list = await run(['memory', 'list']);
    expect(list.stdout.split('\n').filter(Boolean)).toEqual([
      `${taskId}  WR-2  r1  task · not_started  Write the launch post`,
      `${projectId}  #1  r1  project · planned  Website relaunch [web]`,
    ]);
    const tasks = await run(['memory', 'list', '--project', projectId, '--json']);
    expect(JSON.parse(tasks.stdout).items.map((item: { id: string }) => item.id)).toEqual([taskId]);

    const search = await run(['memory', 'search', 'launch', 'post']);
    expect(search.stdout).toContain(taskId);
    expect((await run(['memory', 'search', 'nothing-here'])).stdout).toBe('No matching records.\n');

    const updated = await run([
      'memory',
      'update',
      taskId,
      '--revision',
      '1',
      '--reason',
      'Started',
      '--status',
      'in_progress',
    ]);
    expect(updated.stdout).toContain('Updated task');
    expect(updated.stdout).toContain('(revision 2)');
    const stale = await run([
      'memory',
      'write',
      taskId,
      '--revision',
      '1',
      '--reason',
      'Stale',
      '--title',
      'x',
    ]);
    expect(stale.code).toBe(1);
    expect(stale.stderr).toContain('Error (revision_conflict)');

    const note = idOf((await run(['memory', 'add', 'note', 'Tone of voice'])).stdout);
    const linked = await run(['memory', 'link', note, taskId, '--link-type', 'related_to']);
    expect(linked.code).toBe(0);
    expect(linked.stdout).toContain('related_to');

    const show = await run(['memory', 'show', taskId, '--history']);
    expect(show.stdout).toContain('Write the launch post');
    expect(show.stdout).toContain('task · in_progress, revision 2');
    expect(show.stdout).toContain('fields:   priority=high, assignee=Claude');
    expect(show.stdout).toContain(`part of project "Website relaunch" (${projectId})`);
    expect(show.stdout).toContain('related note "Tone of voice"');
    expect(show.stdout).toContain('Draft for the blog.');
    expect(show.stdout).toMatch(/r2 {2}update .* unisoul CLI — Started/);

    const json = JSON.parse((await run(['memory', 'show', taskId, '--json', '--history'])).stdout);
    expect(json.record).toMatchObject({ id: taskId, status: 'in_progress', revision: 2 });
    expect(json.revisions).toHaveLength(2);

    const archived = await run(['memory', 'archive', note, '--reason', 'Done']);
    expect(archived.stdout).toContain('Archived note');
    expect((await run(['memory', 'list', '--type', 'note'])).stdout).toBe(
      'No memory records yet.\n',
    );
    expect((await run(['memory', 'list', '--type', 'note', '--archived'])).stdout).toContain(
      '(archived)',
    );
    await run(['memory', 'unarchive', note, '--reason', 'Back']);

    // The same database the MCP server uses.
    const store = new SqliteMemoryStore({ path: join(env.UNISOUL_HOME, 'memory.db') });
    expect((await store.getRecord(taskId)).record.createdByName).toBe('unisoul CLI');
    await store.close();
  });

  it('takes refs and keys, and shows sprints and the board', async () => {
    const { run, env } = await workspace();
    await run(['memory', 'add', 'project', 'Development', '--key', 'dev']);
    const task = await run(['memory', 'add', 'task', 'Ship', '--project', 'DEV-1']);
    expect(task.stdout).toContain(' DEV-2 (revision 1): Ship');
    const show = await run(['memory', 'show', 'DEV-2']);
    expect(show.stdout).toContain('ref:      DEV-2');
    const store = new SqliteMemoryStore({ path: join(env.UNISOUL_HOME, 'memory.db') });
    const sprint = await store.createSprint({ name: 'MVP' });
    await store.assignSprint({ taskIds: ['DEV-2'], sprintId: sprint.id });
    await store.startSprint({ sprintId: sprint.id });
    await store.close();
    const sprints = await run(['memory', 'sprints']);
    expect(sprints.stdout).toContain('Current  MVP  (workspace, 0/1 done)');
    const board = await run(['memory', 'board']);
    expect(board.stdout).toBe('MVP (Current)\n\nnot_started (1)\n  DEV-2  Ship  [Development]\n');
  });

  it('uses --db and reports usage and memory errors', async () => {
    const { run, cwd } = await workspace();
    const added = await run([
      'memory',
      'add',
      'decision',
      'Ship Tuesday',
      '--db',
      'm.db',
      '--due',
      '2026-12-15',
    ]);
    expect(added.code).toBe(0);
    const show = await run(['memory', 'show', idOf(added.stdout), '--db', 'm.db']);
    expect(show.stdout).toContain('decided_on=2026-12-15');
    expect(memoryDbPath({ db: 'm.db' }, { cwd, env: {}, stdout: () => {} })).toBe(
      join(cwd, 'm.db'),
    );

    for (const argv of [
      ['memory'],
      ['memory', 'forget'],
      ['memory', 'search'],
      ['memory', 'add', 'epic', 'x'],
      ['memory', 'add', 'task'],
      ['memory', 'show'],
      ['memory', 'update', '33333333-3333-4333-8333-333333333333'],
      ['memory', 'link', 'a'],
      ['memory', 'link', 'a', 'b', '--link-type', 'blocks'],
      ['memory', 'archive', 'a'],
      ['memory', 'list', '--limit', '0'],
    ]) {
      const result = await run(argv);
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.stderr).toContain('Usage:');
    }
    const missing = await run(['memory', 'show', '33333333-3333-4333-8333-333333333333']);
    expect(missing).toMatchObject({ code: 1 });
    expect(missing.stderr).toContain('Error (not_found)');
    const secret = await run(['memory', 'add', 'note', 'Keys', '--body', `ghp_${'F'.repeat(30)}`]);
    expect(secret.stderr).toContain('Error (secret_detected)');
    expect(HELP).toContain('unisoul memory list');
    expect(HELP).not.toMatch(/\bAI\b/);
  });
});
