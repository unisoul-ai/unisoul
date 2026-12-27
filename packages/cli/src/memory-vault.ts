/**
 * A vault: the workspace as a folder of Markdown, to read and edit.
 *
 *     files/                       raw sources, with manifest.json
 *     knowledge/<id>.md            Knowledge Hubs and every other Knowledge record
 *     knowledge/<hub>/index.md     generated for each hub, not read back
 *     projects/<project>/<id>.md   a project and the project-space records in it
 *     projects/<project>/sprints/  its sprints
 *     projects/<id>.md             project-space records that are in no project
 *     projects/sprints/            workspace sprints
 *     other/<id>.md                records whose space the store does not say
 *
 * Import also reads the layout before it: records at the root and in
 * `project-<project id>/` folders. Both can be in one vault.
 */
import { readdir } from 'node:fs/promises';
import { dirname, join, posix, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  allowedTaskStatuses,
  deriveMemorySpace,
  hubIndexMarkdown,
  isMemoryRecordType,
  MEMORY_LIMITS,
  MemoryError,
  normalizeExpectedRevision,
  normalizeProjectStatuses,
  normalizeReason,
  normalizeSprintDate,
  normalizeSprintGoal,
  normalizeSprintName,
  normalizeSprintPosition,
  normalizeSprintSlug,
  validateCreate,
  type MemoryActor,
  type MemoryBatchOperation,
  type MemoryHubIndex,
  type MemoryRecordWithLinks,
  type MemorySprintPatch,
  type MemorySprintWithCounts,
  type MemoryStatusProject,
  type MemoryStore,
  type MemoryUpdatePatch,
} from '@unisoul-ai/memory';
import { parse, stringify } from 'yaml';
import { UsageError } from './usage.js';
import { exportFiles, VaultFiles, type FilesSummary } from './vault-files.js';
import {
  checkDirectory,
  distinctNames,
  ensureDirectory,
  readBounded,
  slugify,
  writeNew,
} from './vault-io.js';

const MAX_BYTES = 1024 * 1024;
const RECORD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const KNOWLEDGE = 'knowledge';
const PROJECTS = 'projects';
const OTHER = 'other';
const SPRINTS = 'sprints';
const INDEX = 'index.md';

function recordId(value: unknown): string {
  if (typeof value !== 'string' || !RECORD_ID.test(value)) {
    throw new UsageError('Vault record and project IDs must be UUIDs.');
  }
  return value;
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

function hubMetadata({ hub }: MemoryRecordWithLinks) {
  return hub ? { slug: hub.slug, order: hub.displayOrder } : null;
}

function withFrontMatter(header: Record<string, unknown>, body: string): string {
  const markdown = '---\n' + stringify(header, { aliasDuplicateObjects: false }) + '---\n' + body;
  if (Buffer.byteLength(markdown) > MAX_BYTES) throw new Error('Vault record exceeds 1 MiB.');
  return markdown;
}

// ---------------------------------------------------------------------- export

/** Folder name by id: the title, with the start of the id where titles are shared. */
function folderNames(
  items: ReadonlyArray<{ id: string; title: string }>,
  reserved: readonly string[] = [],
): Map<string, string> {
  return distinctNames(
    items.map(({ id, title }) => ({ id: recordId(id), name: slugify(title), suffix: id })),
    reserved,
  );
}

async function projectFolders(store: MemoryStore): Promise<Map<string, string>> {
  const projects: Array<{ id: string; title: string }> = [];
  let cursor: string | null = null;
  do {
    const page = await store.search({
      type: 'project',
      includeArchived: true,
      cursor,
      limit: 100,
    });
    projects.push(...page.items.map(({ record }) => record));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return folderNames(projects, [SPRINTS]);
}

/** Where a record goes, from the root. Its space decides, then the project it is in. */
function recordFolder(
  { record, space }: MemoryRecordWithLinks,
  parentId: string | undefined,
  projects: ReadonlyMap<string, string>,
): string {
  if (space === undefined) return OTHER;
  if (space === 'knowledge') return KNOWLEDGE;
  const folder = projects.get(record.type === 'project' ? record.id : (parentId ?? ''));
  return folder === undefined ? PROJECTS : `${PROJECTS}/${folder}`;
}

/** A hub's index with its pages linked to their files. */
function linkedIndex(
  index: MemoryHubIndex,
  from: string,
  paths: ReadonlyMap<string, string>,
): string {
  const link = (id: string) => posix.relative(from, paths.get(id)!);
  const linked = <T extends { id: string }>(pages: T[]) =>
    pages.map((page) => (paths.has(page.id) ? { ...page, url: link(page.id) } : page));
  return (
    hubIndexMarkdown({
      ...index,
      byType: index.byType.map((group) => ({ ...group, pages: linked(group.pages) })),
      byTopic: index.byTopic.map((group) => ({ ...group, pages: linked(group.pages) })),
    }) +
    `\n[Hub page](${link(index.record.id)})\n\n` +
    '<!-- Generated by unisoul memory export. Import does not read this file. -->\n'
  );
}

function sprintHeader(sprint: MemorySprintWithCounts) {
  return {
    id: sprint.id,
    kind: 'sprint',
    revision: sprint.revision,
    project: sprint.projectId,
    status: sprint.status,
    name: sprint.name,
    slug: sprint.slug,
    goal: sprint.goal,
    starts_on: sprint.startsOn,
    ends_on: sprint.endsOn,
    position: sprint.position,
    started_at: sprint.startedAt?.toISOString() ?? null,
    completed_at: sprint.completedAt?.toISOString() ?? null,
    archived_at: sprint.archivedAt?.toISOString() ?? null,
  };
}

export interface VaultExport {
  /** Records written. */
  exported: number;
  /** Files written. */
  files: number;
  /** External Files, which are only listed in the manifest. */
  external: number;
  /** Names of Files whose content the workspace has lost. */
  unavailable: string[];
}

export async function exportVault(store: MemoryStore, root: string): Promise<VaultExport> {
  await ensureDirectory(root);
  if ((await readdir(root)).length > 0) throw new UsageError('Export needs an empty vault.');

  const made = new Set<string>();
  const write = async (folder: string, name: string, content: string): Promise<string> => {
    let path = '';
    for (const part of folder.split('/')) {
      path = path ? `${path}/${part}` : part;
      if (!made.has(path)) await ensureDirectory(join(root, path));
      made.add(path);
    }
    await writeNew(join(root, folder, name), content);
    return `${folder}/${name}`;
  };
  for (const folder of [KNOWLEDGE, PROJECTS]) {
    await ensureDirectory(join(root, folder));
    made.add(folder);
  }
  const files = await exportFiles(store, root);
  const projects = await projectFolders(store);
  /** Record id to its path, for the hub indexes. */
  const paths = new Map<string, string>();
  const sprintTasks = new Map<string, string[]>();

  let cursor: string | null = null;
  do {
    const page = await store.search({ includeArchived: true, cursor, limit: 100 });
    const parents = await store.getParentProjects(page.items.map(({ record }) => record.id));
    for (const { record: found } of page.items) {
      const current = await store.getRecord(found.id);
      const { id, ref, revision, type, title, status, tags, aliases, fields, body, sprintId } =
        current.record;
      const links = linkMetadata(current);
      const hub = hubMetadata(current);
      const header = {
        id,
        ref: ref ?? null,
        revision,
        type,
        title,
        status,
        tags,
        aliases: [...(ref ? [ref] : []), ...(aliases ?? [])],
        fields,
        ...(hub ? { hub } : {}),
        ...(sprintId ? { sprint: sprintId } : {}),
        ...(current.files?.length
          ? {
              files: current.files.map(({ citation, file }) => ({
                path: files.paths.get(file.id) ?? null,
                sha256: file.sha256,
                // Only on external Files, so an older CLI still reads the rest.
                ...(file.storageKind === 'external' ? { id: file.id } : {}),
                ...(file.storageKind === 'external' && file.sourceUrl
                  ? { source_url: file.sourceUrl }
                  : {}),
                origin: citation.origin,
                reason: citation.reason,
              })),
            }
          : {}),
        links,
      };
      if (sprintId) sprintTasks.set(sprintId, [...(sprintTasks.get(sprintId) ?? []), id]);
      const folder = recordFolder(current, parents.get(id)?.id, projects);
      paths.set(
        id,
        await write(
          folder,
          recordId(id) + '.md',
          withFrontMatter(header, body + linkFooter(links)),
        ),
      );
    }
    cursor = page.nextCursor;
  } while (cursor !== null);

  const hubs = await store.listHubs({ includeArchived: true });
  const hubFolders = folderNames(
    hubs.map(({ hub, record }) => ({ id: record.id, title: hub.slug ?? record.title })),
  );
  for (const { record } of hubs) {
    const folder = `${KNOWLEDGE}/${hubFolders.get(record.id)!}`;
    const index = await store.getHubIndex(record.id, { includeArchived: true });
    await write(folder, INDEX, linkedIndex(index, folder, paths));
  }

  const sprints = new Map<string | null, MemorySprintWithCounts[]>();
  for (const sprint of await store.listSprints(null, { scope: 'all', includeArchived: true })) {
    sprints.set(sprint.projectId, [...(sprints.get(sprint.projectId) ?? []), sprint]);
  }
  for (const [projectId, group] of sprints) {
    const names = folderNames(group.map(({ id, slug }) => ({ id, title: slug })));
    const project = projectId === null ? undefined : projects.get(projectId);
    const folder = [PROJECTS, ...(project ? [project] : []), SPRINTS].join('/');
    for (const sprint of group) {
      const tasks = (sprintTasks.get(sprint.id) ?? []).sort();
      const body = [
        '<!-- The tasks in this sprint. Generated: import does not read this list. -->',
        ...tasks.map((id) => `- [[${id}]]`),
      ].join('\n');
      await write(
        folder,
        names.get(sprint.id)! + '.md',
        withFrontMatter(sprintHeader(sprint), body + '\n'),
      );
    }
  }
  return {
    exported: paths.size,
    files: files.exported,
    external: files.external,
    unavailable: files.unavailable,
  };
}

// ---------------------------------------------------------------------- import

const RECORD_KEYS = [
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
const SPRINT_KEYS = [
  'id',
  'kind',
  'revision',
  'project',
  'status',
  'name',
  'slug',
  'goal',
  'starts_on',
  'ends_on',
  'position',
  'started_at',
  'completed_at',
  'archived_at',
];

/** One Markdown file of a vault. */
interface VaultEntry {
  path: string;
  /** Its path from the root, as this system writes paths. */
  name: string;
  /**
   * Its folder: a legacy one (the root or `project-<id>`), or one of the
   * three-folder layout, from the root with `/`.
   */
  folder: { legacy: true } | { legacy: false; at: string };
  kind: 'record' | 'sprint';
}

async function readEntry(entry: VaultEntry) {
  const bytes = await readBounded(entry.path, MAX_BYTES, {
    notRegular: 'Expected a regular Markdown file.',
    tooLarge: 'Vault record exceeds 1 MiB.',
  });
  const markdown = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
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
  const allowed =
    entry.kind === 'sprint'
      ? SPRINT_KEYS
      : entry.folder.legacy
        ? RECORD_KEYS
        : [...RECORD_KEYS, 'hub', 'sprint', 'files'];
  if (Object.keys(header).some((key) => !allowed.includes(key))) {
    throw new UsageError('Unrecognized vault front matter field.');
  }
  return {
    header: header as Record<string, unknown>,
    body: markdown.slice(match[0].length).replace(/\r\n/g, '\n'),
  };
}

/** Every record and sprint file in the vault, in a fixed order. `note` hears what is left out. */
async function vaultEntries(root: string, note: (text: string) => void): Promise<VaultEntry[]> {
  const out: VaultEntry[] = [];
  const list = async (folder: string) => {
    await checkDirectory(folder);
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  };
  const add = (path: string, folder: VaultEntry['folder'], kind: VaultEntry['kind'] = 'record') =>
    out.push({ path, name: relative(root, path), folder, kind });

  /** A folder of the three-folder layout. `inside` handles its subfolders. */
  const walk = async (
    at: string,
    kind: VaultEntry['kind'],
    inside?: (name: string) => Promise<void>,
  ) => {
    for (const entry of await list(join(root, at))) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isFile() && entry.name.endsWith('.md')) {
        add(join(root, at, entry.name), { legacy: false, at }, kind);
      } else if (entry.isDirectory() && inside) {
        await inside(entry.name);
      } else if (!entry.isFile()) {
        note(`${at}/${entry.name}: ignored, not a folder or file of the vault layout.`);
      }
    }
  };

  for (const entry of await list(root)) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith('.md')) add(path, { legacy: true });
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('project-')) {
      recordId(entry.name.slice('project-'.length));
      for (const file of await list(path)) {
        if (file.isFile() && file.name.endsWith('.md')) {
          add(join(path, file.name), { legacy: true });
        }
      }
    } else if (entry.name === OTHER) {
      await walk(OTHER, 'record');
    } else if (entry.name === KNOWLEDGE) {
      await walk(KNOWLEDGE, 'record', async (hub) => {
        for (const file of await list(join(root, KNOWLEDGE, hub))) {
          if (file.name === INDEX || file.name.startsWith('.')) continue;
          note(`${KNOWLEDGE}/${hub}/${file.name}: ignored. Put pages directly in ${KNOWLEDGE}/.`);
        }
      });
    } else if (entry.name === PROJECTS) {
      await walk(PROJECTS, 'record', async (project) => {
        const at = `${PROJECTS}/${project}`;
        if (project === SPRINTS) return walk(at, 'sprint');
        await walk(at, 'record', async (name) => {
          if (name === SPRINTS) await walk(`${at}/${name}`, 'sprint');
          else note(`${at}/${name}: ignored, not a folder of the vault layout.`);
        });
      });
    }
  }
  return out;
}

export interface VaultPlan {
  create: string[];
  update: string[];
  unchanged: string[];
  /** Citations the import adds, as `<record> -> <File>`. */
  cite: string[];
  files: FilesSummary;
  /** What the import leaves alone that the person may not expect. */
  notes: string[];
}

/** A citation to add once its File and record exist. */
interface PlannedCitation {
  /** The record's id, or the `clientRef` of the operation that creates it. */
  record: { id: string } | { clientRef: string };
  /** The File's key in `VaultFiles`. */
  file: string;
  reason?: string;
}

export interface PlannedVault {
  summary: VaultPlan;
  hasChanges: boolean;
  /** Write the plan. Files come first and citations after the records, which are one batch. */
  apply(store: MemoryStore, actor: MemoryActor): Promise<void>;
}

/** What the vault says about its projects, read before the plan needs it. */
interface VaultProjects {
  /**
   * The task statuses each project will have after the import, by project ID.
   * Read first, because a task file can sort before its project's.
   */
  statuses: Map<string, MemoryStatusProject>;
  /** The project each `projects/<folder>` stands for. */
  folders: Map<string, string>;
}

/** A file that does not read here is reported when the plan reaches it. */
async function vaultProjects(entries: readonly VaultEntry[]): Promise<VaultProjects> {
  const statuses = new Map<string, MemoryStatusProject>();
  const folders = new Map<string, string>();
  /** For a project that is itself Knowledge, and so not in its folder. */
  const fromChildren = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind === 'sprint') continue;
    try {
      const { header } = await readEntry(entry);
      if (header.id === undefined) continue;
      const at = !entry.folder.legacy && entry.folder.at.includes('/') ? entry.folder.at : null;
      if (header.type !== 'project') {
        const parent = (header.links as Array<Record<string, unknown>> | undefined)?.find(
          (link) => link.direction === 'in' && link.type === 'contains',
        );
        if (at && parent) fromChildren.set(at, recordId(parent.id));
        continue;
      }
      const id = recordId(header.id);
      if (at) folders.set(at, id);
      const own = (header.fields as Record<string, unknown> | null)?.statuses ?? null;
      statuses.set(id.toLowerCase(), {
        fields: own === null ? {} : { statuses: normalizeProjectStatuses(own) },
      });
    } catch {
      continue;
    }
  }
  return { statuses, folders: new Map([...fromChildren, ...folders]) };
}

/** The record's own aliases: the list without the ref the export puts first. */
function ownAliases(value: unknown, ref: string | null | undefined): unknown {
  if (!Array.isArray(value) || !ref) return value;
  const at = value.indexOf(ref);
  return at < 0 ? value : value.filter((_, index) => index !== at);
}

/** The Files a record's front matter cites by its own choice, by their key in `VaultFiles`. */
function citedFiles(
  value: unknown,
  files: VaultFiles,
): Array<{ key: string; reason: string | null }> {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new UsageError('files must be a list.');
  const out = new Map<string, { key: string; reason: string | null }>();
  for (const item of value as unknown[]) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new UsageError('Each entry in files needs a path, sha256, id or source_url.');
    }
    const {
      path = null,
      sha256 = null,
      id = null,
      source_url: sourceUrl = null,
      origin = 'cited',
      reason = null,
      ...rest
    } = item as Record<string, unknown>;
    if (Object.keys(rest).length > 0) throw new UsageError('Unrecognized field in files.');
    if (origin !== 'cited' && origin !== 'source_field') {
      throw new UsageError('The origin of a citation is cited or source_field.');
    }
    // The engine makes these itself from fields.file_id.
    if (origin === 'source_field') continue;
    const key = files.keyOf({ path, sha256, id, sourceUrl });
    if (key === null) {
      throw new UsageError(
        `It cites a File that is not in the vault or the workspace: ${JSON.stringify(path ?? sha256 ?? id ?? sourceUrl)}.`,
      );
    }
    if (reason !== null && typeof reason !== 'string') {
      throw new UsageError('The reason of a citation must be text.');
    }
    out.set(key, { key, reason: normalizeReason(reason ?? undefined, false) });
  }
  return [...out.values()];
}

/** The change a sprint file makes, or null. Its status, project and tasks are read-only. */
async function planSprint(
  store: MemoryStore,
  header: Record<string, unknown>,
  reason: string,
): Promise<MemoryBatchOperation | null> {
  if (header.id === undefined) {
    throw new UsageError('Import cannot create sprints. Create it first, then export again.');
  }
  if (SPRINT_KEYS.some((key) => !Object.hasOwn(header, key)) || header.kind !== 'sprint') {
    throw new UsageError('A sprint file must keep all of its front matter.');
  }
  const sprintId = recordId(header.id);
  const { sprint } = await store.getSprint({ sprintId });
  const revision = normalizeExpectedRevision(header.revision, true)!;
  const content = {
    name: normalizeSprintName(header.name),
    slug: normalizeSprintSlug(header.slug),
    goal: normalizeSprintGoal(header.goal),
    startsOn: normalizeSprintDate(header.starts_on, 'starts_on'),
    endsOn: normalizeSprintDate(header.ends_on, 'ends_on'),
    position: normalizeSprintPosition(header.position),
  };
  const patch: MemorySprintPatch = Object.fromEntries(
    Object.entries(content).filter(([key, value]) => value !== sprint[key as keyof typeof content]),
  );
  const stored: Record<string, unknown> = sprintHeader(sprint);
  const readOnly = ['project', 'status', 'started_at', 'completed_at', 'archived_at'];
  if (revision === sprint.revision && readOnly.some((key) => header[key] !== stored[key])) {
    throw new UsageError('The project, status and times of a sprint are read-only.');
  }
  if (Object.keys(patch).length === 0) return null;
  if (revision !== sprint.revision) {
    throw new MemoryError(
      'revision_conflict',
      'Vault revision is stale. Export again before editing.',
      {},
    );
  }
  return {
    action: 'sprint_update',
    input: { sprintId, expectedRevision: revision, reason, patch },
  };
}

export async function planVault(
  store: MemoryStore,
  root: string,
  reason: string,
): Promise<PlannedVault> {
  await checkDirectory(root);
  const files = await VaultFiles.plan(store, root);
  const plan: VaultPlan = {
    create: [],
    update: [],
    unchanged: [],
    cite: [],
    files: files.summary,
    notes: files.notes,
  };
  const entries = await vaultEntries(root, (text) => plan.notes.push(text));
  const operations: MemoryBatchOperation[] = [];
  const citations: PlannedCitation[] = [];
  const seen = new Set<string>();
  const projects = await vaultProjects(entries);
  /** The project whose statuses a task takes: as the vault has it, else as stored. */
  const statusProject = async (id: string | undefined): Promise<MemoryStatusProject> => {
    if (id === undefined) return null;
    const key = id.toLowerCase();
    if (!projects.statuses.has(key)) {
      projects.statuses.set(key, (await store.getRecord(id)).record);
    }
    return projects.statuses.get(key);
  };
  /** `fields` with a source's `file_id` as this workspace knows the File. */
  const localFields = (fields: unknown): unknown => {
    const fileId = (fields as Record<string, unknown> | null | undefined)?.file_id;
    const id = typeof fileId === 'string' ? files.byId(fileId)?.id : null;
    return id ? { ...(fields as Record<string, unknown>), file_id: id } : fields;
  };
  /** Refuse now what the engine would refuse after Files were written. */
  const checkSourceFile = (fileId: unknown) => {
    if (typeof fileId !== 'string') return;
    const file = files.byId(fileId);
    if (!file) {
      throw new UsageError(
        'fields.file_id names a File that is not in the vault or the workspace.',
      );
    }
    if (file.archived) throw new UsageError('fields.file_id names an archived File.');
  };
  const planCitations = (
    name: string,
    value: unknown,
    record: PlannedCitation['record'],
    current?: MemoryRecordWithLinks,
  ) => {
    for (const { key, reason: why } of citedFiles(value, files)) {
      const file = files.byKey(key);
      const has = file?.id && current?.files?.find((cited) => cited.file.id === file.id);
      if (has) {
        if (has.citation.origin === 'cited' && has.citation.reason !== why) {
          plan.notes.push(`${name}: the reason of a citation it already has is not changed.`);
        }
        continue;
      }
      const blocked = !file
        ? 'the content of the File is missing'
        : file.archived
          ? 'the File is archived'
          : current?.record.archivedAt
            ? 'the record is archived'
            : null;
      if (blocked) {
        plan.notes.push(
          `${name}: a citation of ${file?.key.startsWith('url:') || file?.key.startsWith('id:') ? files.nameOf(key) : key.slice(0, 8)} is not added, ${blocked}.`,
        );
        continue;
      }
      citations.push({ record, file: key, ...(why === null ? {} : { reason: why }) });
      plan.cite.push(`${name} -> ${files.nameOf(key)}`);
    }
  };
  // New statuses must exist before tasks use them, and dropped ones must be free first.
  const before: MemoryBatchOperation[] = [];
  const after: MemoryBatchOperation[] = [];
  for (const entry of entries) {
    const { path, name, folder } = entry;
    try {
      const { header, body } = await readEntry(entry);
      if (entry.kind === 'sprint') {
        const operation = await planSprint(store, header, reason);
        (operation ? plan.update : plan.unchanged).push(name);
        if (operation) operations.push(operation);
        continue;
      }
      if (!isMemoryRecordType(header.type)) throw new UsageError('Invalid vault record type.');
      const input = {
        kind: 'create' as const,
        type: header.type,
        title: header.title as string,
        body,
        tags: header.tags as string[] | undefined,
        status: header.status as string | undefined,
        fields: localFields(header.fields) as Record<string, unknown> | undefined,
      };
      if (header.id === undefined) {
        const exported = ['ref', 'revision', 'links', 'hub', 'sprint'];
        if (folder.legacy) exported.push('aliases');
        if (exported.some((key) => key in header)) {
          throw new UsageError('New files must omit exported record metadata.');
        }
        let parentProjectId: string | undefined;
        if (folder.legacy) {
          const projectFolder = dirname(path) === root ? null : dirname(name);
          if (projectFolder) parentProjectId = recordId(projectFolder.slice('project-'.length));
        } else if (folder.at.includes('/')) {
          parentProjectId = projects.folders.get(folder.at);
          if (!parentProjectId) {
            throw new UsageError(
              'New items in a project folder need a record of that project next to them.',
            );
          }
        }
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
          { ...input, ...(folder.legacy ? {} : { aliases: header.aliases as string[] }) },
          input.type === 'task' ? await statusProject(parentProjectId) : null,
        );
        if (!folder.legacy && !parentProjectId && folder.at !== OTHER) {
          const space = deriveMemorySpace(content, { isCompanyHub: false, inProject: false });
          const home = space === 'knowledge' ? KNOWLEDGE : PROJECTS;
          if (home !== folder.at) {
            throw new UsageError(
              `This ${content.type} belongs in ${home}/. The export would move it there.`,
            );
          }
        }
        checkSourceFile(content.fields.file_id);
        const clientRef = `new-${operations.length}`;
        plan.create.push(name);
        operations.push({
          action: 'create',
          clientRef,
          change: { ...input, ...content, parentProjectId },
        });
        planCitations(name, header.files, { clientRef });
        continue;
      }
      const required = ['title', 'status', 'tags', 'fields', ...(folder.legacy ? [] : ['aliases'])];
      if (required.some((key) => !Object.hasOwn(header, key))) {
        throw new UsageError(
          `Existing records must keep ${required.slice(0, -1).join(', ')} and ${required.at(-1)} in front matter.`,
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
        (folder.legacy && !isDeepStrictEqual(header.aliases, record.ref ? [record.ref] : [])) ||
        !isDeepStrictEqual(header.links, links)
      )
        throw new UsageError(
          folder.legacy
            ? 'Record type, ref, aliases and links are read-only; refresh a stale vault.'
            : 'Record type, ref and links are read-only; refresh a stale vault.',
        );
      if (
        !folder.legacy &&
        (!isDeepStrictEqual(header.hub ?? null, hubMetadata(current)) ||
          (header.sprint ?? null) !== (record.sprintId ?? null))
      )
        throw new UsageError(
          'The hub and sprint of a record are read-only; refresh a stale vault.',
        );
      const footer = linkFooter(links);
      if (!body.endsWith(footer))
        throw new UsageError('The generated wikilink footer is read-only.');
      const parentId = current.linksIn.find((link) => link.linkType === 'contains')?.other.id;
      const content = validateCreate(
        {
          ...input,
          body: body.slice(0, body.length - footer.length),
          // A legacy vault does not say which aliases a record has, so it keeps them.
          aliases: folder.legacy
            ? record.aliases && [...record.aliases]
            : (ownAliases(header.aliases, record.ref) as string[]),
        },
        record.type === 'task' ? await statusProject(parentId) : null,
      );
      planCitations(name, header.files, { id }, current);
      const patch: MemoryUpdatePatch = {};
      for (const key of ['title', 'body', 'tags', 'status'] as const) {
        const prior = key === 'body' ? record.body.replace(/\r\n/g, '\n') : record[key];
        if (!isDeepStrictEqual(content[key], prior)) Object.assign(patch, { [key]: content[key] });
      }
      if (!isDeepStrictEqual(content.aliases ?? [], record.aliases ?? [])) {
        patch.aliases = content.aliases ?? [];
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
      checkSourceFile(fields.file_id);
      plan.update.push(name);
      let target = operations;
      if (fields.statuses !== undefined) {
        const stored = allowedTaskStatuses(record);
        const added = allowedTaskStatuses(content).some((status) => !stored.includes(status));
        target = added ? before : after;
      }
      target.push({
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
  const batch = [...before, ...operations, ...after];
  if (batch.length > MEMORY_LIMITS.batchMax) {
    throw new UsageError(
      'Import allows at most ' + MEMORY_LIMITS.batchMax + ' changes in one batch.',
    );
  }
  return {
    summary: plan,
    hasChanges: files.hasChanges || batch.length > 0 || citations.length > 0,
    async apply(target, actor) {
      await files.applyBefore(target, actor);
      // A File that was just added has its own id, which a source may be waiting for.
      for (const { change } of batch.filter((operation) => 'change' in operation)) {
        if (change.kind === 'create') {
          change.fields = localFields(change.fields) as typeof change.fields;
        } else if (change.kind === 'update' && change.patch?.fields) {
          change.patch.fields = localFields(change.patch.fields) as typeof change.patch.fields;
        }
      }
      const refs =
        batch.length > 0
          ? (await target.commitBatch({ operations: batch }, { actor })).clientRefs
          : {};
      for (const { record, file, reason: why } of citations) {
        const cite = {
          recordId: 'id' in record ? record.id : refs[record.clientRef]!.id,
          fileId: files.byKey(file)!.id!,
          ...(why === undefined ? {} : { reason: why }),
        };
        await target.citeFile(cite, { actor });
      }
      await files.applyAfter(target, actor, reason);
    },
  };
}

export function vaultReason(apply: boolean, reason: string | undefined): string {
  return apply ? normalizeReason(reason, true)! : 'Vault import preview';
}
