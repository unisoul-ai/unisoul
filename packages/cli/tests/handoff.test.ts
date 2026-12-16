import { readdirSync, statSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryReplayGuard, verify } from '@unisoul-ai/handoff-protocol';
import { HELP, runCli } from '../src/index.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** A local receiver for wake requests and result webhooks. No real network. */
async function receiver() {
  const received: { url: string; headers: Record<string, string>; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      received.push({ url: req.url ?? '', headers: req.headers as Record<string, string>, body });
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

async function workspace(extraEnv: Record<string, string> = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'unisoul-cli-handoff-'));
  const env = { UNISOUL_HOME: join(cwd, 'home'), ...extraEnv };
  const run = async (argv: string[]) => {
    let stdout = '';
    let stderr = '';
    const code = await runCli(argv, {
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
      cwd,
      env,
    });
    return { code, stdout, stderr };
  };
  return { cwd, env, run };
}

const uuid = (text: string) => /([0-9a-f]{8}-[0-9a-f-]{27})/.exec(text)![1]!;

describe('unisoul handoff', () => {
  it('documents the commands in --help', () => {
    expect(HELP).toContain('unisoul handoff targets add');
    expect(HELP).toContain('unisoul handoff report');
  });

  it('adds a webhook runner, dispatches, reports and delivers a verified result', async () => {
    const runner = await receiver();
    const results = await receiver();
    const { run } = await workspace();

    const added = await run([
      'handoff',
      'targets',
      'add',
      '--agent',
      'local-runner',
      '--provider',
      'webhook',
      '--fire-url',
      `${runner.origin}/wake`,
      '--name',
      'Local runner',
    ]);
    expect(added.code).toBe(0);
    const targetId = uuid(added.stdout);
    const wakeSecret = /(whsec_\S+)/.exec(added.stdout)![1]!;

    const refused = await run(['handoff', 'dispatch', targetId, '--instructions', 'x']);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain('not_granted');

    expect((await run(['handoff', 'grants', 'add', targetId, 'unisoul-cli'])).code).toBe(0);
    const hook = await run([
      'handoff',
      'webhook',
      'set',
      'unisoul-cli',
      `${results.origin}/results`,
    ]);
    const resultSecret = /(whsec_\S+)/.exec(hook.stdout)![1]!;

    const sent = await run([
      'handoff',
      'dispatch',
      targetId,
      '--title',
      'Tidy the README',
      '--instructions',
      'Fix typos.',
    ]);
    expect(sent.code).toBe(0);
    expect(sent.stdout).toMatch(/fired \(fired: accepted\)/);
    const taskId = uuid(sent.stdout);
    const wake = await verify({
      secret: wakeSecret,
      rawBody: runner.received[0]!.body,
      headers: runner.received[0]!.headers,
      replayGuard: false,
    });
    expect(wake).toMatchObject({ ok: true, payload: { task_id: taskId, target_id: targetId } });

    const shown = await run(['handoff', 'show', taskId]);
    expect(shown.stdout).toContain('instructions: Fix typos.');

    const reported = await run([
      'handoff',
      'report',
      taskId,
      '--status',
      'succeeded',
      '--summary',
      'Fixed 3 typos.',
      '--pr-url',
      'https://github.com/example/repo/pull/7',
    ]);
    expect(reported.code).toBe(0);
    const result = await verify({
      secret: resultSecret,
      rawBody: results.received[0]!.body,
      headers: results.received[0]!.headers,
      replayGuard: createMemoryReplayGuard(),
    });
    expect(result).toMatchObject({
      ok: true,
      payload: {
        task_id: taskId,
        status: 'succeeded',
        summary: 'Fixed 3 typos.',
        target_agent_name: 'Local runner',
      },
    });

    const again = await run(['handoff', 'report', taskId, '--status', 'failed', '--summary', 'x']);
    expect(again.code).toBe(1);
    expect(again.stderr).toContain('task_closed');

    const list = await run(['handoff', 'list', '--json']);
    expect(JSON.parse(list.stdout).tasks).toHaveLength(1);
  });

  it('reads a routine token from the environment, never prints it, and keeps it owner-only', async () => {
    const token = 'routine-token-cli-test-only';
    const { run, env } = await workspace({ UNISOUL_ROUTINE_TOKEN: token });
    const added = await run([
      'handoff',
      'targets',
      'add',
      '--agent',
      'nightly',
      '--provider',
      'claude-routine',
      '--fire-url',
      'https://api.anthropic.com/v1/claude_code/routines/trig_01Cli/fire',
    ]);
    expect(added.code).toBe(0);
    expect(added.stdout).not.toContain(token);
    expect((await run(['handoff', 'targets', 'list', '--json'])).stdout).not.toContain(token);
    if (process.platform !== 'win32') {
      const dir = join(env.UNISOUL_HOME, 'handoff-secrets');
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      for (const file of readdirSync(dir))
        expect(statSync(join(dir, file)).mode & 0o777).toBe(0o600);
      expect(statSync(join(env.UNISOUL_HOME, 'handoff.db')).mode & 0o777).toBe(0o600);
    }
  });

  it('refuses a routine target without a token and a fire URL off the allowlist', async () => {
    const { run } = await workspace();
    const noToken = await run([
      'handoff',
      'targets',
      'add',
      '--agent',
      'a',
      '--provider',
      'claude-routine',
      '--fire-url',
      'https://api.anthropic.com/v1/claude_code/routines/trig_01/fire',
    ]);
    expect(noToken.code).toBe(2);
    const { run: run2 } = await workspace({ UNISOUL_ROUTINE_TOKEN: 'x-token' });
    const badUrl = await run2([
      'handoff',
      'targets',
      'add',
      '--agent',
      'a',
      '--provider',
      'claude-routine',
      '--fire-url',
      'https://evil.example/v1/claude_code/routines/trig_01/fire',
    ]);
    expect(badUrl.code).toBe(1);
    expect(badUrl.stderr).toContain('fire_url_not_allowed');
  });
});
