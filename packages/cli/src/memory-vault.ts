import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  allowedTaskStatuses,
  isMemoryRecordType,
  MEMORY_LIMITS,
  MemoryError,
  normalizeExpectedRevision,
  normalizeProjectStatuses,
  normalizeReason,
  validateCreate,
  type MemoryBatchOperation,
  type MemoryRecordWithLinks,
  type MemoryStatusProject,
  type MemoryStore,
  type MemoryUpdatePatch,
} from '@unisoul-ai/memory';
import { parse, stringify } from 'yaml';
import { UsageError } from './usage.js';

const MAX_BYTES = 1024 * 1024;
const RECORD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function recordId(value: unknown): string {
  if (typeof value !== 'string' || !RECORD_ID.test(value)) {
    throw new UsageError('Vault record and project IDs must be UUIDs.');
  }
  return value;
}

// Check the vault root or a directory inside it, without following its symlink.
async function checkDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) {
    throw new UsageError('Vault paths must use real directories, without symlinks.');
  }
}

function linkMetadata({ linksIn, linksOut }: MemoryRecordWithLinks) {
  const links = [
    ...linksIn.map((link) => ({ direction: 'in', type: link.linkType, id: link.other.id })),
    ...linksOut.map((link) => ({ direction: 'out', type: link.linkType, id: link.other.id })),
  ];
  return links.sort((a, b) =>
    (a.direction + a.type + a.id).localeCompare(b.direction + b.type + b.id),
  );
}

function linkFooter(links: ReturnType<typeof linkMetadata>): string {
  if (links.length === 0) return '';
  const ids = [...new Set(links.map((link) => recordId(link.id)))];
  return '\n\n<!-- unisoul:links -->\n' + ids.map((id) => '- [[' + id + ']]\n').join('');
}

export async function exportVault(store: MemoryStore, root: string): Promise<number> {
  await mkdir(root, { mode: 0o700 }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  await checkDirectory(root);
  if ((await readdir(root)).length > 0) throw new UsageError('Export needs an empty vault.');

  const folders = new Set<string>([root]);
  let cursor: string | null = null;
  let count = 0;
  do {
    const page = await store.search({ includeArchived: true, cursor, limit: 100 });
    const parents = await store.getParentProjects(page.items.map(({ record }) => record.id));
    for (const { record } of page.items) {
      const current = await store.getRecord(record.id);
      const parent = parents.get(record.id);
      const project = current.record.type === 'project' ? record.id : parent?.id;
      const folder = project ? join(root, 'project-' + recordId(project)) : root;
      if (!folders.has(folder)) {
        await mkdir(folder, { mode: 0o700 });
        folders.add(folder);
      }
      await checkDirectory(folder);
      const { id, ref, revision, type, title, status, tags, fields, body } = current.record;
      const links = linkMetadata(current);
      const header = {
        id,
        ref: ref ?? null,
        revision,
        type,
        title,
        status,
        tags,
        aliases: ref ? [ref] : [],
        fields,
        links,
      };
      const markdown =
        '---\n' +
        stringify(header, { aliasDuplicateObjects: false }) +
        '---\n' +
        body +
        linkFooter(links);
      if (Buffer.byteLength(markdown) > MAX_BYTES) throw new Error('Vault record exceeds 1 MiB.');
      await writeFile(join(folder, recordId(id) + '.md'), markdown, { flag: 'wx', mode: 0o600 });
      count++;
    }
    cursor = page.nextCursor;
  } while (cursor !== null);
  return count;
}

async function readEntry(path: string) {
  await checkDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new UsageError('Expected a regular Markdown file.');
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_BYTES) throw new UsageError('Vault record exceeds 1 MiB.');
    const markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    const match = /^---\r?\n([\s\S]*?)^---\r?\n/m.exec(markdown);
    if (!match || match.index !== 0) throw new UsageError('Expected YAML front matter.');
    const header: unknown = parse(match[1]!, { maxAliasCount: 0 });
    if (
      typeof header !== 'object' ||
      header === null ||
      Object.getPrototypeOf(header) !== Object.prototype
    ) {
      throw new UsageError('Vault front matter must be a mapping.');
    }
    const allowed = [
      'id',
      'ref',
      'revision',
      'type',
      'title',
      'status',
      'tags',
      'aliases',
      'fields',
      'links',
    ];
    if (Object.keys(header).some((key) => !allowed.includes(key))) {
      throw new UsageError('Unrecognized vault front matter field.');
    }
    return {
      header: header as Record<string, unknown>,
      body: markdown.slice(match[0].length).replace(/\r\n/g, '\n'),
    };
  } finally {
    await file.close();
  }
}

async function* vaultFiles(root: string, folder = root): AsyncGenerator<string> {
  await checkDirectory(folder);
  const entries = await readdir(folder, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(folder, entry.name);
    if (entry.isFile() && entry.name.endsWith('.md')) yield path;
    if (folder === root && entry.isDirectory() && entry.name.startsWith('project-')) {
      recordId(entry.name.slice('project-'.length));
      yield* vaultFiles(root, path);
    }
  }
}

export interface VaultPlan {
  create: string[];
  update: string[];
  unchanged: string[];
  operations: MemoryBatchOperation[];
}

/**
 * The task statuses each project in the vault will have after the import, by
 * project ID. Read first, because a task file can sort before its project's.
 * A file that does not read here is reported when the plan reaches it.
 */
async function vaultProjects(root: string): Promise<Map<string, MemoryStatusProject>> {
  const projects = new Map<string, MemoryStatusProject>();
  for await (const path of vaultFiles(root)) {
    try {
      const { header } = await readEntry(path);
      if (header.type !== 'project' || header.id === undefined) continue;
      const statuses = (header.fields as Record<string, unknown> | null)?.statuses ?? null;
      projects.set(recordId(header.id).toLowerCase(), {
        fields: statuses === null ? {} : { statuses: normalizeProjectStatuses(statuses) },
      });
    } catch {
      continue;
    }
  }
  return projects;
}

export async function planVault(
  store: MemoryStore,
  root: string,
  reason: string,
): Promise<VaultPlan> {
  const plan: VaultPlan = { create: [], update: [], unchanged: [], operations: [] };
  const seen = new Set<string>();
  const projects = await vaultProjects(root);
  /** The project whose statuses a task takes: as the vault has it, else as stored. */
  const statusProject = async (id: string | undefined): Promise<MemoryStatusProject> => {
    if (id === undefined) return null;
    const key = id.toLowerCase();
    if (!projects.has(key)) projects.set(key, (await store.getRecord(id)).record);
    return projects.get(key);
  };
  // New statuses must exist before tasks use them, and dropped ones must be free first.
  const before: MemoryBatchOperation[] = [];
  const after: MemoryBatchOperation[] = [];
  for await (const path of vaultFiles(root)) {
    const name = relative(root, path);
    try {
      const { header, body } = await readEntry(path);
      if (!isMemoryRecordType(header.type)) throw new UsageError('Invalid vault record type.');
      const input = {
        kind: 'create' as const,
        type: header.type,
        title: header.title as string,
        body,
        tags: header.tags as string[] | undefined,
        status: header.status as string | undefined,
        fields: header.fields as Record<string, unknown> | undefined,
      };
      if (header.id === undefined) {
        if (['ref', 'revision', 'aliases', 'links'].some((key) => key in header)) {
          throw new UsageError('New files must omit exported record metadata.');
        }
        const projectFolder = dirname(path) === root ? null : dirname(name);
        const parentProjectId = projectFolder
          ? recordId(projectFolder.slice('project-'.length))
          : undefined;
        if (parentProjectId) {
          const parent = await store.getRecord(parentProjectId);
          if (
            parent.record.type !== 'project' ||
            parent.record.archivedAt ||
            input.type === 'project'
          ) {
            throw new UsageError('New items in a project folder need an active parent project.');
          }
        }
        const content = validateCreate(
          input,
          input.type === 'task' ? await statusProject(parentProjectId) : null,
        );
        plan.create.push(name);
        plan.operations.push({
          action: 'create',
          change: { ...input, ...content, parentProjectId },
        });
        continue;
      }
      if (['title', 'status', 'tags', 'fields'].some((key) => !Object.hasOwn(header, key))) {
        throw new UsageError(
          'Existing records must keep title, status, tags and fields in front matter.',
        );
      }
      const id = recordId(header.id);
      if (seen.has(id.toLowerCase())) throw new UsageError('Duplicate vault record ID.');
      seen.add(id.toLowerCase());
      const current = await store.getRecord(id);
      if (current.record.id !== id) throw new UsageError('Unknown vault record ID.');
      const record = current.record;
      const revision = normalizeExpectedRevision(header.revision, true)!;
      const links = linkMetadata(current);
      if (
        header.type !== record.type ||
        header.ref !== (record.ref ?? null) ||
        !isDeepStrictEqual(header.aliases, record.ref ? [record.ref] : []) ||
        !isDeepStrictEqual(header.links, links)
      )
        throw new UsageError(
          'Record type, ref, aliases and links are read-only; refresh a stale vault.',
        );
      const footer = linkFooter(links);
      if (!body.endsWith(footer))
        throw new UsageError('The generated wikilink footer is read-only.');
      const parentId = current.linksIn.find((link) => link.linkType === 'contains')?.other.id;
      const content = validateCreate(
        { ...input, body: body.slice(0, body.length - footer.length) },
        record.type === 'task' ? await statusProject(parentId) : null,
      );
      const patch: MemoryUpdatePatch = {};
      for (const key of ['title', 'body', 'tags', 'status'] as const) {
        const prior = key === 'body' ? record.body.replace(/\r\n/g, '\n') : record[key];
        if (!isDeepStrictEqual(content[key], prior)) Object.assign(patch, { [key]: content[key] });
      }
      const changedFields = new Set([
        ...Object.keys(record.fields),
        ...Object.keys(content.fields),
      ]);
      const fields = Object.fromEntries(
        [...changedFields]
          .filter((key) => !isDeepStrictEqual(content.fields[key], record.fields[key]))
          .map((key) => [key, content.fields[key] ?? null]),
      );
      if (Object.keys(fields).length) patch.fields = fields;
      if (!Object.keys(patch).length) {
        plan.unchanged.push(name);
        continue;
      }
      if (revision !== record.revision) {
        throw new MemoryError(
          'revision_conflict',
          'Vault revision is stale. Export again before editing.',
          {},
        );
      }
      if (record.archivedAt)
        throw new UsageError('Archived records must be unarchived before editing.');
      plan.update.push(name);
      let operations = plan.operations;
      if (fields.statuses !== undefined) {
        const stored = allowedTaskStatuses(record);
        const added = allowedTaskStatuses(content).some((status) => !stored.includes(status));
        operations = added ? before : after;
      }
      operations.push({
        action: 'update',
        change: { kind: 'update', id, expectedRevision: revision, reason, patch },
      });
    } catch (error) {
      const message =
        JSON.stringify(name) + ': ' + (error instanceof Error ? error.message : String(error));
      if (error instanceof MemoryError) throw new MemoryError(error.code, message, error.details);
      throw new UsageError(message);
    }
  }
  plan.operations = [...before, ...plan.operations, ...after];
  if (plan.operations.length > MEMORY_LIMITS.batchMax) {
    throw new UsageError(
      'Import allows at most ' + MEMORY_LIMITS.batchMax + ' changes in one batch.',
    );
  }
  return plan;
}

export function vaultReason(apply: boolean, reason: string | undefined): string {
  return apply ? normalizeReason(reason, true)! : 'Vault import preview';
}
