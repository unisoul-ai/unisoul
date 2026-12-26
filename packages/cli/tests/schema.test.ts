import { mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_SCHEMA_END, AGENT_SCHEMA_START, agentLeadBlock } from '@unisoul-ai/memory';
import { beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/index.js';

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'unisoul-schema-'));
});

async function run(...argv: string[]) {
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
    env: {},
  });
  return { code, stdout, stderr };
}

const file = (name: string) => readFile(join(cwd, name), 'utf8');

describe('unisoul schema', () => {
  it('prints the block and writes nothing', async () => {
    const local = await run('schema');
    expect(local.code).toBe(0);
    expect(local.stdout.startsWith(`${AGENT_SCHEMA_START}\n`)).toBe(true);
    expect(local.stdout.endsWith(`${AGENT_SCHEMA_END}\n`)).toBe(true);
    expect(local.stdout).toContain(agentLeadBlock({ pillars: { files: true } }));
    expect(local.stdout).toContain('memory_write action=add_file');
    expect(local.stdout).not.toContain('aa__');
    const hosted = await run('schema', '--hosted');
    for (const name of ['aa__memory ', 'aa__memory_write', 'aa__whoami']) {
      expect(hosted.stdout).toContain(name);
    }
    // The hosted connector does not offer the File actions yet.
    expect(hosted.stdout).toContain('**Files** (planned)');
    expect(hosted.stdout).not.toContain('add_file');
    expect(await readdir(cwd)).toEqual([]);
  });

  it.each([
    [[], ['AGENTS.md']],
    [['--client', 'agents'], ['AGENTS.md']],
    [['--client', 'cursor'], ['AGENTS.md']],
    [['--client', 'claude'], ['CLAUDE.md']],
    [
      ['--client', 'all'],
      ['AGENTS.md', 'CLAUDE.md'],
    ],
  ])('creates the files of %j', async (args, names) => {
    expect((await run('schema', ...args, '--write', '.')).code).toBe(0);
    expect((await readdir(cwd)).sort()).toEqual(names);
    for (const name of names) expect(await file(name)).toBe((await run('schema')).stdout);
    expect((await run('schema', ...args, '--check')).code).toBe(0);
  });

  it('changes nothing outside the markers and is idempotent', async () => {
    const block = (await run('schema')).stdout.trimEnd();
    const before = '\uFEFF# Rules  \n\nKeep `me`.\t';
    await writeFile(join(cwd, 'AGENTS.md'), before);
    await run('schema', '--write', '.');
    expect(await file('AGENTS.md')).toBe(`${before}\n\n${block}\n`);

    // Text added around the block stays, and a stale block is replaced in place.
    const after = '\n\n## Mine\n\nAlso me, no newline at the end';
    const stale = `${AGENT_SCHEMA_START}\nold $& text\n${AGENT_SCHEMA_END}`;
    await writeFile(join(cwd, 'AGENTS.md'), `${before}\n${stale}${after}`);
    expect((await run('schema', '--write', '.')).stdout).toContain('written');
    expect(await file('AGENTS.md')).toBe(`${before}\n${block}${after}`);
    expect((await run('schema', '--write', '.')).stdout).toContain('unchanged');
    expect(await file('AGENTS.md')).toBe(`${before}\n${block}${after}`);
  });

  it('keeps CRLF line endings', async () => {
    await writeFile(join(cwd, 'AGENTS.md'), '# Rules\r\n');
    await run('schema', '--write', '.');
    const text = await file('AGENTS.md');
    expect(text.replaceAll('\r\n', '')).not.toContain('\n');
    expect((await run('schema', '--check')).code).toBe(0);
    expect((await run('schema', '--write', '.')).stdout).toContain('unchanged');
  });

  it('fails --check when the block is missing or stale, without writing', async () => {
    const missing = await run('schema', '--check', '--write', '.');
    expect(missing).toMatchObject({ code: 1, stdout: expect.stringContaining('missing') });
    expect(await readdir(cwd)).toEqual([]);

    await run('schema', '--write', '.');
    // Local names are in the file, hosted ones are asked for.
    const text = await file('AGENTS.md');
    const stale = await run('schema', '--check', '--hosted', '--json');
    expect(stale.code).toBe(1);
    expect(JSON.parse(stale.stdout)).toEqual({
      ok: false,
      files: [{ path: join(cwd, 'AGENTS.md'), state: 'stale' }],
    });
    expect(await file('AGENTS.md')).toBe(text);
    expect((await run('schema', '--check', '--client', 'all')).code).toBe(1);
  });

  it('refuses broken markers and files that are not UTF-8, and writes no file', async () => {
    for (const bad of [
      `${AGENT_SCHEMA_START}\nno end\n`,
      `${AGENT_SCHEMA_END}\n${AGENT_SCHEMA_START}\n`,
      `${AGENT_SCHEMA_START}\n${AGENT_SCHEMA_END}\n`.repeat(2),
    ]) {
      await writeFile(join(cwd, 'CLAUDE.md'), bad);
      const result = await run('schema', '--client', 'all', '--write', '.');
      expect(result).toMatchObject({ code: 1, stderr: expect.stringContaining('CLAUDE.md') });
      expect(await file('CLAUDE.md')).toBe(bad);
      expect(await readdir(cwd)).toEqual(['CLAUDE.md']);
    }
    await writeFile(join(cwd, 'CLAUDE.md'), Buffer.from([0x23, 0xff, 0xfe]));
    const binary = await run('schema', '--client', 'claude', '--write', '.');
    expect(binary).toMatchObject({ code: 1, stderr: expect.stringContaining('not UTF-8') });
  });

  it('treats a marker named in a sentence as text', async () => {
    const prose = `Do not edit between \`${AGENT_SCHEMA_START}\` and its end.\n`;
    await writeFile(join(cwd, 'AGENTS.md'), prose);
    expect((await run('schema', '--write', '.')).code).toBe(0);
    expect((await file('AGENTS.md')).startsWith(prose)).toBe(true);
    expect((await run('schema', '--check')).code).toBe(0);
  });

  it('writes one block when CLAUDE.md is a link to AGENTS.md', async () => {
    await writeFile(join(cwd, 'AGENTS.md'), '# Rules\n');
    await symlink('AGENTS.md', join(cwd, 'CLAUDE.md'));
    await run('schema', '--client', 'all', '--write', '.');
    expect((await file('AGENTS.md')).split(AGENT_SCHEMA_START)).toHaveLength(2);
    expect((await run('schema', '--client', 'all', '--check')).code).toBe(0);
  });

  it('rejects bad usage, and is in the help', async () => {
    expect((await run('schema', '--client', 'vim')).code).toBe(2);
    expect((await run('schema', 'somewhere')).code).toBe(2);
    expect(await run('schema', '--write', 'nowhere')).toMatchObject({
      code: 1,
      stderr: expect.stringContaining('is not a folder'),
    });
    expect((await run('--help')).stdout).toContain('unisoul schema [--client');
  });
});
