import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contractFixturesDir } from '@unisoul-ai/directory-client';
import { readPersonaFolder, validatePersonaFolder } from '@unisoul-ai/engine';
import { HELP, runCli, type CliIo } from '../src/index.js';

const ANDI = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'persona-spec',
  'fixtures',
  'andi-seo-aeo-cmo',
);

async function run(
  argv: string[],
  options: { cwd?: string; fetch?: CliIo['fetch']; env?: CliIo['env'] } = {},
) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    cwd: options.cwd ?? (await mkdtemp(join(tmpdir(), 'unisoul-cli-'))),
    env: options.env ?? {},
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return { code, stdout, stderr };
}

describe('unisoul init and validate', () => {
  it('creates a complete persona folder', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'unisoul-cli-'));
    const result = await run(
      [
        'init',
        'launch-desk',
        '--name',
        'Launch Desk',
        '--mission',
        'Ship each launch with a clear story.',
        '--soul',
        'Agree the date first, then the story.',
        '--skill',
        'launch-plan',
        '--app',
        'notion:works_with',
      ],
      { cwd },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Created launch-desk');
    expect(result.stdout).toContain('checklist: complete');
    const persona = await readPersonaFolder(join(cwd, 'launch-desk'));
    expect(persona.soul.apps).toEqual([
      { app_slug: 'notion', relation: 'works_with', connectable: false, note: null },
    ]);

    const validated = await run(['validate', 'launch-desk', '--json'], { cwd });
    expect(validated.code).toBe(0);
    expect(JSON.parse(validated.stdout)).toMatchObject({
      ok: true,
      complete: true,
      slug: 'launch-desk',
      revision: 1,
    });
  });

  it('validates the Andi fixture and shows checklist warnings', async () => {
    const result = await run(['validate', ANDI]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Valid: Andi (andi-seo-aeo-cmo');
    expect(result.stdout).toContain('4 knowledge entries');
    expect(result.stdout).toContain('missing_skills');
  });

  it('exits 1 for a folder that is not a persona, and 2 for usage errors', async () => {
    expect((await run(['validate'])).code).toBe(1);
    const missing = await run(['init', 'x', '--name', 'X']);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('--name and --mission');
    expect(
      (await run(['init', 'x', '--name', 'X', '--mission', 'Y', '--app', 'notion:maybe'])).code,
    ).toBe(2);
    expect((await run(['frobnicate'])).code).toBe(2);
    expect((await run(['--nope'])).code).toBe(2);
    expect((await run(['--help'])).code).toBe(0);
    expect((await run(['--version'])).stdout).toBe('0.3.10\n');
  });

  it('reports the version in package.json', async () => {
    const pkg = JSON.parse(
      await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
    ) as { version: string };
    expect((await run(['--version'])).stdout).toBe(`${pkg.version}\n`);
  });

  it('reports engine errors without a stack trace', async () => {
    const result = await run([
      'init',
      'x',
      '--name',
      'X',
      '--mission',
      'Y',
      '--slug',
      'Not A Slug',
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error (invalid_slug)');
  });
});

describe('unisoul directory commands in fixture mode', () => {
  it('lists personas, skills and listings', async () => {
    const personas = await run(['personas', 'list', '--fixtures']);
    expect(personas.code).toBe(0);
    expect(personas.stdout).toContain('launch-desk  r2  Launch Desk');
    const skills = await run(['skills', 'list', '--fixtures']);
    expect(skills.stdout).toContain('release-notes-writer  r3  Release notes writer [MIT, bundle]');
    expect(skills.stdout).toContain(
      'competitor-scan  r1  Competitor scan [Apache-2.0, source_fetch]',
    );
    const listings = await run(['listings', 'list', '--json'], {
      env: { UNISOUL_DIRECTORY_FIXTURES: '1' },
    });
    expect(JSON.parse(listings.stdout).items).toHaveLength(2);
  });

  it('fetches a persona into a folder, then pins a skill from its bundle', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'unisoul-cli-'));
    const fetched = await run(['personas', 'fetch', 'launch-desk', '--fixtures'], { cwd });
    expect(fetched.code).toBe(0);
    const dir = join(cwd, 'launch-desk');
    expect(await readFile(join(dir, 'SOUL.md'), 'utf8')).toBe(
      await readFile(join(contractFixturesDir(), 'personas.launch-desk.soul.md'), 'utf8'),
    );
    expect(fetched.stdout).toContain('Fetched launch-desk revision 2 by Unisoul');

    const pinned = await run(
      ['skills', 'fetch', 'release-notes-writer', '--persona', 'launch-desk', '--fixtures'],
      { cwd },
    );
    expect(pinned.code).toBe(0);
    expect(pinned.stdout).toContain('Pinned release-notes-writer revision 3 (3 files)');
    const persona = await readPersonaFolder(dir);
    expect(persona.soul.revision).toBe(2);
    expect(persona.skillsLock?.skills['release-notes-writer']).toMatchObject({
      revision: 3,
      licence: 'MIT',
      source: 'fixtures',
    });
    const validation = await validatePersonaFolder(dir);
    expect(validation.ok).toBe(true);
    expect(validation.issues.filter((issue) => issue.code === 'skill_unpinned')).toHaveLength(1);

    const sourceOnly = await run(
      ['skills', 'fetch', 'competitor-scan', '--persona', 'launch-desk', '--fixtures'],
      { cwd },
    );
    expect(sourceOnly.code).toBe(1);
    expect(sourceOnly.stderr).toContain('https://github.com/example-org/marketing-skills');
    expect((await readPersonaFolder(dir)).skillsLock?.skills['competitor-scan']).toBeUndefined();

    const again = await run(['personas', 'fetch', 'launch-desk', '--fixtures'], { cwd });
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('folder_not_empty');
  });

  it('refuses revoked revisions and names the replacement', async () => {
    const persona = await run([
      'personas',
      'fetch',
      'launch-desk',
      '--revision',
      '1',
      '--fixtures',
    ]);
    expect(persona.code).toBe(1);
    expect(persona.stderr).toContain('Use revision 2 instead.');
    const cwd = await mkdtemp(join(tmpdir(), 'unisoul-cli-'));
    await run(['init', 'p', '--name', 'P', '--mission', 'M'], { cwd });
    const skill = await run(
      [
        'skills',
        'fetch',
        'release-notes-writer',
        '--revision',
        '2',
        '--persona',
        'p',
        '--fixtures',
      ],
      { cwd },
    );
    expect(skill.code).toBe(1);
    expect(skill.stderr).toContain('Use revision 3 instead.');
  });

  it('defaults to the hosted directory, then --base-url, then $UNISOUL_DIRECTORY_URL', async () => {
    const urls: string[] = [];
    const fetch: CliIo['fetch'] = async (url) => {
      urls.push(String(url));
      throw new TypeError('offline in tests');
    };
    await run(['skills', 'list'], { fetch });
    await run(['skills', 'list'], {
      fetch,
      env: { UNISOUL_DIRECTORY_URL: 'https://env.example.test' },
    });
    await run(['skills', 'list', '--base-url', 'https://flag.example.test'], {
      fetch,
      env: { UNISOUL_DIRECTORY_URL: 'https://env.example.test' },
    });
    expect(urls.map((url) => new URL(url).origin)).toEqual([
      'https://api.unisoul.ai',
      'https://env.example.test',
      'https://flag.example.test',
    ]);
    expect(HELP).toContain('Defaults to https://api.unisoul.ai');
    expect(HELP).not.toContain('not served yet');
  });

  it('explains how to work offline when the live directory is unreachable', async () => {
    const result = await run(['personas', 'list', '--base-url', 'https://directory.example.test'], {
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--fixtures');
  });
});

describe('unisoul mcp', () => {
  it('serves the local MCP server on the given streams until stdin closes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'unisoul-cli-home-'));
    const stdin = new PassThrough();
    const stdoutStream = new PassThrough();
    let out = '';
    stdoutStream.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
    });
    let stderr = '';
    let stdout = '';
    const running = runCli(['mcp', '--home', home, '--fixtures'], {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      cwd: home,
      env: {},
      stdin,
      stdoutStream,
    });
    stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`,
    );
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'directory_list_skills', arguments: {} } })}\n`,
    );
    stdin.end();
    expect(await running).toBe(0);

    const replies = out
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { id: number; result: Record<string, unknown> });
    expect(replies.map((reply) => reply.id)).toEqual([1, 2]);
    expect(replies[0]?.result.serverInfo).toMatchObject({ name: 'unisoul-local' });
    const content = replies[1]?.result.content as Array<{ text: string }>;
    expect(content[0]?.text).toContain('release-notes-writer');
    // Nothing but protocol on stdout; diagnostics go to stderr.
    expect(stdout).toBe('');
    expect(stderr).toContain(home);
    expect(stderr).toContain('fixtures');
  });

  it('rejects extra arguments', async () => {
    const result = await run(['mcp', 'serve']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('mcp takes no arguments');
  });
});
