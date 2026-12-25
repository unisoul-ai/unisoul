import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  AGENT_SCHEMA_END,
  AGENT_SCHEMA_START,
  HOSTED_AGENT_GUIDANCE,
  LOCAL_AGENT_GUIDANCE,
  agentSchemaMarkdown,
} from '@unisoul-ai/memory';
import type { CliIo } from './cli.js';
import { UsageError } from './usage.js';

/** The file each client reads. Cursor and Codex read AGENTS.md. */
const CLIENT_FILES: Readonly<Record<string, readonly string[]>> = {
  agents: ['AGENTS.md'],
  claude: ['CLAUDE.md'],
  cursor: ['AGENTS.md'],
  all: ['AGENTS.md', 'CLAUDE.md'],
};

export interface SchemaValues {
  client?: string | undefined;
  hosted?: boolean | undefined;
  write?: string | undefined;
  check?: boolean | undefined;
  json?: boolean | undefined;
}

/** The file cannot be edited safely. Nothing was written. */
class SchemaFileError extends Error {}

type SchemaState = 'missing' | 'stale' | 'current';

interface SchemaFile {
  path: string;
  state: SchemaState;
  /** The whole file with the current block in place. */
  next: string;
}

/** Start and end offsets of every line that is only `marker`. */
function markerLines(text: string, marker: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === marker) out.push([start, start + line.replace(/\r$/, '').length]);
    start += line.length + 1;
  }
  return out;
}

/**
 * Put `block` into `text`: replace the marked block, or add it at the end when
 * there is none. Text outside the markers is returned byte for byte.
 */
export function applySchemaBlock(
  text: string,
  block: string,
): { state: SchemaState; next: string } | { error: string } {
  const starts = markerLines(text, AGENT_SCHEMA_START);
  const ends = markerLines(text, AGENT_SCHEMA_END);
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const local = block.replaceAll('\n', newline);
  if (starts.length === 0 && ends.length === 0) {
    const gap =
      text === '' || text.endsWith(newline.repeat(2))
        ? ''
        : text.endsWith('\n')
          ? newline
          : newline.repeat(2);
    return { state: 'missing', next: `${text}${gap}${local}${newline}` };
  }
  if (starts.length !== 1 || ends.length !== 1 || ends[0]![0] < starts[0]![0]) {
    return {
      error: `needs exactly one ${AGENT_SCHEMA_START} line followed by one ${AGENT_SCHEMA_END} line. Fix the markers by hand, then run this again.`,
    };
  }
  const from = starts[0]![0];
  const to = ends[0]![1];
  return {
    state: text.slice(from, to) === local ? 'current' : 'stale',
    next: `${text.slice(0, from)}${local}${text.slice(to)}`,
  };
}

async function readText(path: string): Promise<string> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw new SchemaFileError(`Could not read ${path}: ${(error as Error).message}`);
  }
  try {
    // Refuse what would not survive a round trip, and keep a byte order mark.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SchemaFileError(`${path} is not UTF-8 text.`);
  }
}

async function loadFile(path: string, block: string): Promise<SchemaFile> {
  const applied = applySchemaBlock(await readText(path), block);
  if ('error' in applied) throw new SchemaFileError(`${path} ${applied.error}`);
  return { path, ...applied };
}

export async function cmdSchema(
  positionals: string[],
  values: SchemaValues,
  io: CliIo,
): Promise<number> {
  if (positionals.length > 0) {
    throw new UsageError('schema takes no arguments. Use --write <dir> to write files.');
  }
  const client = values.client ?? 'agents';
  if (!Object.hasOwn(CLIENT_FILES, client)) {
    throw new UsageError(`--client takes ${Object.keys(CLIENT_FILES).join(', ')}.`);
  }
  if (values.write !== undefined && values.write.trim() === '') {
    throw new UsageError('--write needs a folder.');
  }
  const block = agentSchemaMarkdown(
    values.hosted
      ? { ...HOSTED_AGENT_GUIDANCE, connection: 'hosted' }
      : { ...LOCAL_AGENT_GUIDANCE, connection: 'local' },
  );
  if (values.write === undefined && !values.check) {
    io.stdout(`${block}\n`);
    return 0;
  }

  const dir = resolve(io.cwd, values.write ?? '.');
  try {
    if (!(await stat(dir).catch(() => null))?.isDirectory()) {
      throw new SchemaFileError(`${dir} is not a folder.`);
    }
    // Read every file before writing any, so a refused one leaves all of them alone.
    const files: SchemaFile[] = [];
    for (const name of CLIENT_FILES[client]!) files.push(await loadFile(join(dir, name), block));

    if (values.check) {
      const ok = files.every((file) => file.state === 'current');
      if (values.json) {
        const states = files.map(({ path, state }) => ({ path, state }));
        io.stdout(`${JSON.stringify({ ok, files: states }, null, 2)}\n`);
      } else {
        for (const { path, state } of files) io.stdout(`${state.padEnd(7)} ${path}\n`);
        if (!ok) io.stderr('Run unisoul schema --write <dir> with the same options to update.\n');
      }
      return ok ? 0 : 1;
    }

    const written: Array<{ path: string; state: 'written' | 'unchanged' }> = [];
    for (const { path, state, next } of files) {
      if (state !== 'current') {
        try {
          await writeFile(path, next);
        } catch (error) {
          throw new SchemaFileError(`Could not write ${path}: ${(error as Error).message}`);
        }
      }
      written.push({ path, state: state === 'current' ? 'unchanged' : 'written' });
    }
    if (values.json) {
      io.stdout(`${JSON.stringify({ ok: true, files: written }, null, 2)}\n`);
    } else {
      for (const { path, state } of written) io.stdout(`${state.padEnd(9)} ${path}\n`);
    }
    return 0;
  } catch (error) {
    if (error instanceof SchemaFileError) {
      io.stderr(`Error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}
