import { resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import {
  createDirectoryClient,
  createFixtureFetch,
  DirectoryError,
  DEFAULT_DIRECTORY_URL,
  FIXTURE_BASE_URL,
  DirectoryRevokedError,
  DirectorySourceFetchError,
  type DirectoryClient,
  type FetchLike,
} from '@unisoul-ai/directory-client';
import {
  createPersonaFolder,
  EngineError,
  pinSkillInFolder,
  SOUL_FILE,
  validatePersonaFolder,
  writePersonaFolder,
  type EngineIssue,
  type PersonaAppRef,
  type PersonaFolderValidation,
} from '@unisoul-ai/engine';
import { runStdioServer } from '@unisoul-ai/mcp-local';
import { HandoffError } from '@unisoul-ai/handoff';
import { MemoryError, ReadOnlyMemoryOpenError } from '@unisoul-ai/memory';
import { ToolError as CoreToolError, type Fetcher } from '@unisoul-ai/tools';
import { DEFAULT_TOOLS_API_URL } from '@unisoul-ai/tools/client';
import { cmdHandoff } from './handoff.js';
import { cmdMemory } from './memory.js';
import { cmdSchema } from './schema.js';
import { cmdTools } from './tools.js';
import { UsageError } from './usage.js';

export const CLI_VERSION = '0.3.12';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  env: Record<string, string | undefined>;
  /** Overrides the network fetch. Ignored in fixture mode. */
  fetch?: FetchLike;
  /** Overrides how local tools (`unisoul tools`, `unisoul mcp`) read pages. */
  toolFetcher?: Fetcher;
  /** Streams for `unisoul mcp`. Default to the process's stdin and stdout. */
  stdin?: Readable;
  stdoutStream?: Writable;
}

export const HELP = `unisoul — local Persona engine

Usage:
  unisoul init <dir> --name <name> --mission <text> [--slug <slug>] [--description <text>]
                     [--soul <text>] [--skill <slug>]... [--app <slug>:<requires|works_with>]...
  unisoul validate [dir]
  unisoul personas list [--q <text>] [--skill <slug>] [--app <slug>] [--limit <n>]
  unisoul personas fetch <slug> [--revision <n>] [--out <dir>] [--force]
  unisoul skills list [--q <text>] [--app <slug>] [--limit <n>]
  unisoul skills fetch <slug> --persona <dir> [--revision <n>]
  unisoul listings list [--q <text>] [--limit <n>]
  unisoul memory list [--type <type>] [--status <s>] [--project <id>] [--tag <t>] [--archived]
  unisoul memory search <text> [same filters as list]
  unisoul memory show <id|ref> [--history]
  unisoul memory export --vault <dir>
  unisoul memory import --vault <dir> [--apply --reason <text>]
  unisoul memory add <project|task|note|decision> <title> [--body <text>] [--tag <t>]...
                     [--status <s>] [--project <id>] [--priority <p>] [--assignee <name>]
                     [--area <name>] [--due <YYYY-MM-DD>] [--key <KEY>]
  unisoul memory update <id> --revision <n> --reason <text> [--title <t>] [--body <text>]
                     [--status <s>] [--tag <t>]... [--priority <p>] [--assignee <name>] [--due <date>]
  unisoul memory archive|unarchive <id> --reason <text>
  unisoul memory link <from-id> <to-id> [--link-type contains|depends_on|related_to]
                     [--reason <text>] [--replace-parent] [--status <s>]
  unisoul memory sprints [--project <id>] [--status current|next|future|done] [--archived]
  unisoul memory board [current|next|<slug>|<sprint-id>] [--project <id>]
  unisoul handoff targets add --agent <runner> --provider claude-routine|webhook --fire-url <url>
                     [--name <text>] [--token-file <path> | --token-env <VAR>]
  unisoul handoff targets list | remove <target-id> | token <target-id>
  unisoul handoff grants add|remove <target-id> <agent>
  unisoul handoff grants list <target-id>
  unisoul handoff webhook set <agent> <url> | remove <agent> | test <agent>
  unisoul handoff dispatch <target-id> --instructions <text> [--title <t>] [--as <agent>]
  unisoul handoff list [--status <s>] [--target <id>] [--limit <n>]
  unisoul handoff show <task-id>
  unisoul handoff report <task-id> --status succeeded|failed --summary <text> [--pr-url <url>]
  unisoul handoff tick
  unisoul tools search [query] [--category <c>] [--limit <n>] [--local]
  unisoul tools inspect <tool-id> [--local]
  unisoul tools run <tool-id> --url <url> | --input <json> [--local]
  unisoul tools usage
  unisoul schema [--client agents|claude|cursor|all] [--hosted] [--write <dir>] [--check]
  unisoul mcp [--home <dir>]

Agent rules for a repository (unisoul schema):
  Prints the rules that tell Agents when to read Knowledge and update Projects, as a
  Markdown block. (unisoul init creates persona folders; it does not write this block.)
  --write <dir>       Insert or replace only that block in the client's file in <dir>.
  --check             Write nothing; exit 1 when the block is missing or out of date.
                      Checks the --write folder, or the current one.
  --client <client>   agents and cursor: AGENTS.md (default). claude: CLAUDE.md. all: both.
  --hosted            Use the hosted connector's tool names instead of the local server's.

MCP server (unisoul mcp):
  Starts the local MCP server on stdin and stdout so an Agent can use local personas.
  --home <dir>        Library root, or set $UNISOUL_HOME. Defaults to ~/.unisoul.
  Directory tools use the hosted directory unless --fixtures or --base-url is given.

Memory (unisoul memory):
  Projects, tasks, notes and decisions shared by every Agent on this machine, kept in
  one SQLite file. The same memory the MCP server's memory tools read and write.
  --db <path>         Memory database, or set $UNISOUL_MEMORY_DB.
                      Defaults to memory.db in --home, $UNISOUL_HOME or ~/.unisoul.
  update (alias write) needs the revision you last read, so two writers cannot clobber
  each other. Nothing is deleted; archive hides a record and unarchive restores it.
  Any id also takes a ref: DEV-12 (project key and number), #12 or 12.

Agent Handoff (unisoul handoff):
  One Agent hands a task to another: a Claude Code routine (experimental) or any runner
  behind a signed webhook. A target is the runner; a grant lets an Agent hand it tasks.
  Only the task id is sent; the runner reads the instructions with read_task and reports
  once with report_result. A task whose fire may have reached the runner (fire_unknown)
  is never fired again. Routine tokens are read from $UNISOUL_ROUTINE_TOKEN, --token-file
  or --token-env (never a flag value) and kept owner-only in handoff-secrets/.
  --db <path>         Handoff database, or set $UNISOUL_HANDOFF_DB.
                      Defaults to handoff.db in --home, $UNISOUL_HOME or ~/.unisoul.
  --as <agent>        Who a dispatch is sent as. Defaults to unisoul-cli.
  report records the result on the runner's behalf. dispatch, report and tick also
  time out overdue tasks and send due result webhooks.

Tools (unisoul tools):
  Free SEO and answer engine audits run on this machine and need no account. With
  $UNISOUL_API_KEY set, tools commands use the hosted Unisoul API instead, which can
  have more tools. Every result says whether it is local or hosted.
  --local             Use the free local tools even when $UNISOUL_API_KEY is set.
  --url <url>         The page to check; short for --input '{"url":"<url>"}'.
  --input <json>      The tool's whole input, as inspect describes it.
  --api-url <url>     Hosted API origin, or set $UNISOUL_API_URL.
                      Defaults to ${DEFAULT_TOOLS_API_URL}.

Directory options:
  --fixtures          Answer directory calls from the bundled contract fixtures (offline).
  --base-url <url>    Directory origin for live calls, or set $UNISOUL_DIRECTORY_URL.
                      Defaults to ${DEFAULT_DIRECTORY_URL}.

Other options:
  --json              Print machine-readable JSON.
  --help, --version
`;

const OPTIONS = {
  name: { type: 'string' },
  slug: { type: 'string' },
  mission: { type: 'string' },
  description: { type: 'string' },
  soul: { type: 'string' },
  skill: { type: 'string', multiple: true },
  app: { type: 'string', multiple: true },
  q: { type: 'string' },
  limit: { type: 'string' },
  revision: { type: 'string' },
  out: { type: 'string' },
  persona: { type: 'string' },
  home: { type: 'string' },
  db: { type: 'string' },
  type: { type: 'string' },
  status: { type: 'string' },
  project: { type: 'string' },
  tag: { type: 'string', multiple: true },
  body: { type: 'string' },
  title: { type: 'string' },
  priority: { type: 'string' },
  assignee: { type: 'string' },
  area: { type: 'string' },
  due: { type: 'string' },
  reason: { type: 'string' },
  vault: { type: 'string' },
  apply: { type: 'boolean' },
  key: { type: 'string' },
  'link-type': { type: 'string' },
  'replace-parent': { type: 'boolean' },
  archived: { type: 'boolean' },
  history: { type: 'boolean' },
  agent: { type: 'string' },
  as: { type: 'string' },
  provider: { type: 'string' },
  'fire-url': { type: 'string' },
  'token-file': { type: 'string' },
  'token-env': { type: 'string' },
  instructions: { type: 'string' },
  summary: { type: 'string' },
  'pr-url': { type: 'string' },
  target: { type: 'string' },
  client: { type: 'string' },
  hosted: { type: 'boolean' },
  write: { type: 'string' },
  check: { type: 'boolean' },
  category: { type: 'string' },
  local: { type: 'boolean' },
  url: { type: 'string' },
  input: { type: 'string' },
  'api-url': { type: 'string' },
  'base-url': { type: 'string' },
  fixtures: { type: 'boolean' },
  force: { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

type Values = ReturnType<typeof parse>['values'];

function parse(argv: string[]) {
  return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
}

function positiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new UsageError(`${flag} must be a positive whole number.`);
  }
  return number;
}

function parseApp(value: string): PersonaAppRef {
  const [slug, relation = 'works_with'] = value.split(':');
  if (!slug || (relation !== 'requires' && relation !== 'works_with')) {
    throw new UsageError(`--app takes <slug>:<requires|works_with>, got "${value}".`);
  }
  return { slug, relation };
}

function directory(
  values: Values,
  io: CliIo,
): { client: DirectoryClient; mode: 'fixtures' | 'live' } {
  const fixtures = values.fixtures === true || io.env.UNISOUL_DIRECTORY_FIXTURES === '1';
  const baseUrl = fixtures
    ? FIXTURE_BASE_URL
    : values['base-url']?.trim() || io.env.UNISOUL_DIRECTORY_URL?.trim() || DEFAULT_DIRECTORY_URL;
  return {
    client: createDirectoryClient({
      baseUrl,
      userAgent: `unisoul-cli/${CLI_VERSION}`,
      ...(fixtures ? { fetch: createFixtureFetch() } : io.fetch ? { fetch: io.fetch } : {}),
    }),
    mode: fixtures ? 'fixtures' : 'live',
  };
}

function issueLine(issue: EngineIssue): string {
  const where = issue.path ? ` (${issue.path})` : '';
  return `  ${issue.severity.padEnd(7)} ${issue.code}${where}: ${issue.message}`;
}

function printValidation(
  io: CliIo,
  dir: string,
  result: PersonaFolderValidation,
  json: boolean,
): void {
  if (json) {
    io.stdout(
      `${JSON.stringify(
        {
          dir,
          ok: result.ok,
          complete: result.complete,
          sha256: result.sha256,
          slug: result.persona?.soul.slug ?? null,
          revision: result.persona?.soul.revision ?? null,
          issues: result.issues,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  const persona = result.persona;
  const label = persona
    ? `${persona.soul.name} (${persona.soul.slug}, revision ${persona.soul.revision ?? '-'})`
    : dir;
  io.stdout(`${result.ok ? 'Valid' : 'Not valid'}: ${label}\n`);
  if (persona) {
    io.stdout(
      `  ${persona.soul.skills.length} skills (${Object.keys(persona.skillsLock?.skills ?? {}).length} pinned), ` +
        `${persona.soul.apps.length} apps, ${persona.knowledgeFiles.length} knowledge entries\n`,
    );
    io.stdout(`  checklist: ${result.complete ? 'complete' : 'incomplete'}\n`);
  }
  for (const issue of result.issues) {
    io.stdout(`${issueLine(issue)}\n`);
  }
}

async function cmdInit(positionals: string[], values: Values, io: CliIo): Promise<number> {
  const target = positionals[0];
  if (!target) {
    throw new UsageError('init needs a folder: unisoul init <dir> --name <name> --mission <text>');
  }
  if (!values.name || !values.mission) {
    throw new UsageError('init needs --name and --mission.');
  }
  const dir = resolve(io.cwd, target);
  const persona = await createPersonaFolder(dir, {
    name: values.name,
    mission: values.mission,
    ...(values.slug ? { slug: values.slug } : {}),
    ...(values.description ? { description: values.description } : {}),
    ...(values.soul ? { soul: values.soul } : {}),
    skills: values.skill ?? [],
    apps: (values.app ?? []).map(parseApp),
  });
  const result = await validatePersonaFolder(dir);
  if (values.json) {
    printValidation(io, dir, result, true);
  } else {
    io.stdout(`Created ${persona.soul.slug} in ${dir}\n`);
    printValidation(io, dir, result, false);
  }
  return result.ok ? 0 : 1;
}

async function cmdValidate(positionals: string[], values: Values, io: CliIo): Promise<number> {
  const dir = resolve(io.cwd, positionals[0] ?? '.');
  const result = await validatePersonaFolder(dir);
  printValidation(io, dir, result, values.json === true);
  return result.ok ? 0 : 1;
}

function printJson(io: CliIo, value: unknown): void {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

async function cmdPersonas(positionals: string[], values: Values, io: CliIo): Promise<number> {
  const [action, slug] = positionals;
  const { client } = directory(values, io);
  if (action === 'list') {
    const page = await client.listPersonas({
      ...(values.q ? { q: values.q } : {}),
      ...(values.skill?.[0] ? { skill: values.skill[0] } : {}),
      ...(values.app?.[0] ? { app: values.app[0] } : {}),
      ...(values.limit ? { limit: positiveInt(values.limit, '--limit') } : {}),
    });
    if (values.json) {
      printJson(io, page);
      return 0;
    }
    for (const item of page.items) {
      io.stdout(
        `${item.slug}  r${item.revision}  ${item.name} — ${item.mission_goal ?? item.description ?? ''}\n`,
      );
    }
    if (page.items.length === 0) {
      io.stdout('No personas found.\n');
    }
    if (page.next_cursor) {
      io.stdout(`More results: next cursor ${page.next_cursor}\n`);
    }
    return 0;
  }
  if (action === 'fetch') {
    if (!slug) {
      throw new UsageError('personas fetch needs a slug.');
    }
    const revision = positiveInt(values.revision, '--revision');
    const persona = await client.getPersona(slug, revision === undefined ? {} : { revision });
    if (persona.revocation.revoked) {
      throw new DirectoryRevokedError(
        `${persona.slug} revision ${persona.revision} was revoked.`,
        persona.revocation,
        null,
      );
    }
    const dir = resolve(io.cwd, values.out ?? slug);
    await writePersonaFolder(
      dir,
      { soulMarkdown: persona.soul_md },
      { overwrite: values.force === true },
    );
    const result = await validatePersonaFolder(dir);
    if (values.json) {
      printValidation(io, dir, result, true);
    } else {
      io.stdout(
        `Fetched ${persona.slug} revision ${persona.revision} by ${persona.creator.display_name} into ${dir}/${SOUL_FILE}\n`,
      );
      const pinnable = persona.skills.map((skill) => skill.skill_slug);
      if (pinnable.length > 0) {
        io.stdout(
          `Pin its skills with: ${pinnable.map((item) => `unisoul skills fetch ${item} --persona ${dir}`).join('; ')}\n`,
        );
      }
      printValidation(io, dir, result, false);
    }
    return result.ok ? 0 : 1;
  }
  throw new UsageError('personas takes list or fetch.');
}

async function cmdSkills(positionals: string[], values: Values, io: CliIo): Promise<number> {
  const [action, slug] = positionals;
  const { client, mode } = directory(values, io);
  if (action === 'list') {
    const page = await client.listSkills({
      ...(values.q ? { q: values.q } : {}),
      ...(values.app?.[0] ? { app: values.app[0] } : {}),
      ...(values.limit ? { limit: positiveInt(values.limit, '--limit') } : {}),
    });
    if (values.json) {
      printJson(io, page);
      return 0;
    }
    for (const item of page.items) {
      const route = item.licence.redistributable ? 'bundle' : item.licence.distribution;
      io.stdout(
        `${item.slug}  r${item.revision}  ${item.name} [${item.licence.license_spdx ?? 'no licence'}, ${route}]\n`,
      );
    }
    if (page.items.length === 0) {
      io.stdout('No skills found.\n');
    }
    return 0;
  }
  if (action === 'fetch') {
    if (!slug) {
      throw new UsageError('skills fetch needs a slug.');
    }
    if (!values.persona) {
      throw new UsageError('skills fetch needs --persona <dir> to pin the skill into.');
    }
    const dir = resolve(io.cwd, values.persona);
    const revision =
      positiveInt(values.revision, '--revision') ?? (await client.getSkill(slug)).revision;
    const bundle = await client.downloadSkillBundle(slug, revision);
    const persona = await pinSkillInFolder(dir, {
      slug: bundle.slug,
      revision: bundle.revision,
      manifest_sha256: bundle.manifest_sha256,
      source: mode === 'fixtures' ? 'fixtures' : client.baseUrl,
      licence: bundle.licence.license_spdx,
      attribution: bundle.licence.attribution,
      files: bundle.files.map((file) => ({
        path: file.path,
        content: file.content,
        encoding: file.encoding,
        sha256: file.sha256,
      })),
    });
    const result = await validatePersonaFolder(dir);
    if (values.json) {
      printValidation(io, dir, result, true);
    } else {
      io.stdout(
        `Pinned ${bundle.slug} revision ${bundle.revision} (${bundle.files.length} files) into ${dir}\n`,
      );
      if (bundle.licence.attribution) {
        io.stdout(`  attribution: ${bundle.licence.attribution}\n`);
      }
      io.stdout(`  persona is now at revision ${persona.soul.revision}\n`);
      printValidation(io, dir, result, false);
    }
    return result.ok ? 0 : 1;
  }
  throw new UsageError('skills takes list or fetch.');
}

async function cmdListings(positionals: string[], values: Values, io: CliIo): Promise<number> {
  if (positionals[0] !== 'list') {
    throw new UsageError('listings takes list.');
  }
  const { client } = directory(values, io);
  const page = await client.listListings({
    ...(values.q ? { q: values.q } : {}),
    ...(values.limit ? { limit: positiveInt(values.limit, '--limit') } : {}),
  });
  if (values.json) {
    printJson(io, page);
    return 0;
  }
  for (const item of page.items) {
    io.stdout(
      `${item.slug}  ${item.name}${item.official ? ' (official)' : ''}${item.connect_ready ? ' · connect ready' : ''}\n`,
    );
  }
  if (page.items.length === 0) {
    io.stdout('No apps found.\n');
  }
  return 0;
}

async function cmdMcp(positionals: string[], values: Values, io: CliIo): Promise<number> {
  if (positionals.length > 0) {
    throw new UsageError('mcp takes no arguments.');
  }
  await runStdioServer({
    env: {
      ...io.env,
      ...(values.home ? { UNISOUL_HOME: resolve(io.cwd, values.home) } : {}),
      ...(values.fixtures ? { UNISOUL_DIRECTORY_FIXTURES: '1' } : {}),
      ...(values['base-url'] ? { UNISOUL_DIRECTORY_URL: values['base-url'] } : {}),
      ...(values['api-url'] ? { UNISOUL_API_URL: values['api-url'] } : {}),
    },
    // stdout carries the protocol, so diagnostics go to stderr.
    log: (line) => io.stderr(`[unisoul-mcp] ${line}\n`),
    ...(io.fetch ? { fetch: io.fetch } : {}),
    ...(io.toolFetcher ? { toolFetcher: io.toolFetcher } : {}),
    ...(io.stdin ? { stdin: io.stdin } : {}),
    ...(io.stdoutStream ? { stdout: io.stdoutStream } : {}),
  });
  return 0;
}

function reportError(error: unknown, io: CliIo, live: boolean): number {
  if (error instanceof UsageError) {
    io.stderr(`${error.message}\n\n${HELP}`);
    return 2;
  }
  if (error instanceof DirectorySourceFetchError) {
    const licence = error.licence;
    io.stderr(
      `${error.message}\nThis skill can only be fetched from its publisher:\n` +
        `  repository: ${licence.source_repo_url ?? 'unknown'}\n` +
        `  commit:     ${licence.source_commit_sha ?? 'unknown'}\n` +
        `  path:       ${licence.source_path ?? 'unknown'}\n` +
        `  licence:    ${licence.license_spdx ?? 'unknown'}\n`,
    );
    return 1;
  }
  if (error instanceof DirectoryRevokedError) {
    const replacement = error.revocation.replacement_revision;
    io.stderr(
      `${error.message} ${error.revocation.message ?? ''}`.trim() +
        (replacement ? `\nUse revision ${replacement} instead.` : '') +
        '\n',
    );
    return 1;
  }
  if (
    error instanceof DirectoryError ||
    error instanceof EngineError ||
    error instanceof MemoryError ||
    error instanceof HandoffError ||
    error instanceof CoreToolError
  ) {
    io.stderr(`Error (${error.code}): ${error.message}\n`);
    return 1;
  }
  if (error instanceof ReadOnlyMemoryOpenError) {
    io.stderr(error.message + '\n');
    return 1;
  }
  if (live && error instanceof TypeError) {
    io.stderr(
      `Could not reach the directory: ${error.message}\n` +
        'Check your network or --base-url, or add --fixtures to use the bundled contract fixtures offline.\n',
    );
    return 1;
  }
  throw error;
}

/** Run the CLI. Returns the process exit code: 0 success, 1 failure, 2 usage error. */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.stdout(`${CLI_VERSION}\n`);
    return 0;
  }
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    io.stdout(HELP);
    return values.help ? 0 : 2;
  }
  const live = !(values.fixtures === true || io.env.UNISOUL_DIRECTORY_FIXTURES === '1');
  try {
    switch (command) {
      case 'init':
        return await cmdInit(rest, values, io);
      case 'validate':
        return await cmdValidate(rest, values, io);
      case 'personas':
        return await cmdPersonas(rest, values, io);
      case 'skills':
        return await cmdSkills(rest, values, io);
      case 'listings':
        return await cmdListings(rest, values, io);
      case 'tools':
        return await cmdTools(rest, values, io, `unisoul-cli/${CLI_VERSION}`);
      case 'schema':
        return await cmdSchema(rest, values, io);
      case 'mcp':
        return await cmdMcp(rest, values, io);
      case 'memory':
        return await cmdMemory(rest, values, io);
      case 'handoff':
        return await cmdHandoff(rest, values, io);
      default:
        throw new UsageError(`Unknown command "${command}".`);
    }
  } catch (error) {
    return reportError(error, io, live);
  }
}
