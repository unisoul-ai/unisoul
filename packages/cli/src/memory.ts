import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  defaultMemoryDbPath,
  InMemoryMemoryStore,
  isDefaultMemoryDbPath,
  isUnderUnisoulHome,
  MEMORY_LINK_TYPES,
  MEMORY_RECORD_TYPES,
  memoryRecordView,
  revisionView,
  SqliteMemoryStore,
  linkView,
  boardView,
  sprintWithCountsView,
  type MemoryActor,
  type MemoryLinkType,
  type MemoryLinkView,
  type MemoryRecord,
  type MemoryRecordType,
  type MemorySearchOptions,
  type MemoryStore,
  type MemoryTaskPriority,
} from '@unisoul-ai/memory';
import { exportVault, planVault, vaultReason } from './memory-vault.js';
import { UsageError } from './usage.js';

/** How CLI writes appear in memory history. */
export const CLI_MEMORY_ACTOR: MemoryActor = { name: 'unisoul CLI', client: 'unisoul-cli' };

export interface MemoryCommandValues {
  type?: string;
  status?: string;
  project?: string;
  tag?: string[];
  body?: string;
  title?: string;
  priority?: string;
  assignee?: string;
  area?: string;
  due?: string;
  reason?: string;
  vault?: string;
  apply?: boolean;
  revision?: string;
  limit?: string;
  db?: string;
  home?: string;
  key?: string;
  'link-type'?: string;
  'replace-parent'?: boolean;
  archived?: boolean;
  history?: boolean;
  json?: boolean;
}

export interface MemoryCommandIo {
  stdout: (text: string) => void;
  cwd: string;
  env: Record<string, string | undefined>;
}

/** The database the CLI uses: --db, then $UNISOUL_MEMORY_DB, then memory.db in the library root. */
export function memoryDbPath(values: MemoryCommandValues, io: MemoryCommandIo): string {
  if (values.db) {
    return resolve(io.cwd, values.db);
  }
  return defaultMemoryDbPath({
    ...io.env,
    ...(values.home ? { UNISOUL_HOME: resolve(io.cwd, values.home) } : {}),
  });
}

/** The library root the CLI uses for memory: --home, then $UNISOUL_HOME, then ~/.unisoul. */
function memoryHomeEnv(
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Record<string, string | undefined> {
  return values.home ? { UNISOUL_HOME: resolve(io.cwd, values.home) } : io.env;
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

function recordType(value: string | undefined, where: string): MemoryRecordType {
  if (!value || !(MEMORY_RECORD_TYPES as readonly string[]).includes(value)) {
    throw new UsageError(`${where} must be one of: ${MEMORY_RECORD_TYPES.join(', ')}.`);
  }
  return value as MemoryRecordType;
}

/** Task and decision fields from flags. Only flags that were given are set. */
function fieldsFrom(values: MemoryCommandValues, type: MemoryRecordType): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (values.priority !== undefined) fields.priority = values.priority;
  if (values.assignee !== undefined) fields.assignee = values.assignee;
  if (values.area !== undefined) fields.area = values.area;
  if (values.due !== undefined) {
    fields[type === 'decision' ? 'decided_on' : 'due'] = values.due;
  }
  return fields;
}

function printJson(io: MemoryCommandIo, value: unknown): void {
  io.stdout(`${JSON.stringify(value, null, 2)}\n`);
}

function recordLine(record: MemoryRecord): string {
  const tags = record.tags.length > 0 ? ` [${record.tags.join(', ')}]` : '';
  const archived = record.archivedAt ? ' (archived)' : '';
  const ref = record.ref ? `${record.ref}  ` : '';
  return `${record.id}  ${ref}r${record.revision}  ${record.type} · ${record.status}  ${record.title}${tags}${archived}\n`;
}

function fieldsText(fields: Record<string, unknown>): string {
  return Object.entries(fields)
    .map(
      ([key, value]) =>
        `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`,
    )
    .join(', ');
}

function linkLine(link: MemoryLinkView): string {
  return `    ${link.label} ${link.other.type} "${link.other.title}" (${link.other.id})${link.other.archived ? ' (archived)' : ''}\n`;
}

async function cmdList(
  store: MemoryStore,
  query: string | undefined,
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  const options: MemorySearchOptions = {
    ...(query !== undefined ? { query } : {}),
    ...(values.type !== undefined ? { type: recordType(values.type, '--type') } : {}),
    ...(values.status !== undefined ? { status: values.status } : {}),
    ...(values.project !== undefined ? { projectId: values.project } : {}),
    ...(values.tag?.[0] !== undefined ? { tag: values.tag[0] } : {}),
    ...(values.priority !== undefined ? { priority: values.priority as MemoryTaskPriority } : {}),
    ...(values.assignee !== undefined ? { assignee: values.assignee } : {}),
    ...(values.area !== undefined ? { area: values.area } : {}),
    includeArchived: values.archived === true || values.status === 'archived',
    ...(values.limit ? { limit: positiveInt(values.limit, '--limit') } : {}),
  };
  const result = await store.search(options);
  if (values.json) {
    printJson(io, {
      items: result.items.map((hit) => ({
        ...memoryRecordView(hit.record),
        ...(hit.rank === null ? {} : { rank: hit.rank }),
      })),
      next_cursor: result.nextCursor,
    });
    return 0;
  }
  for (const hit of result.items) {
    io.stdout(recordLine(hit.record));
  }
  if (result.items.length === 0) {
    io.stdout(query === undefined ? 'No memory records yet.\n' : 'No matching records.\n');
  }
  if (result.nextCursor) {
    io.stdout('More results: raise --limit to see them.\n');
  }
  return 0;
}

async function cmdShow(
  store: MemoryStore,
  id: string | undefined,
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  if (!id) {
    throw new UsageError('memory show needs a record id.');
  }
  const found = await store.getRecord(id);
  const history = values.history ? await store.getHistory(id, { limit: 100 }) : null;
  if (values.json) {
    printJson(io, {
      record: memoryRecordView(found.record),
      links_out: found.linksOut.map(linkView),
      links_in: found.linksIn.map(linkView),
      ...(history ? { revisions: history.map(revisionView) } : {}),
    });
    return 0;
  }
  const record = found.record;
  io.stdout(`${record.title}\n`);
  io.stdout(`  id:       ${record.id}\n`);
  if (record.ref)
    io.stdout(`  ref:      ${record.ref}${record.key ? ` (key ${record.key})` : ''}\n`);
  io.stdout(
    `  type:     ${record.type} · ${record.status}, revision ${record.revision}${record.archivedAt ? ' (archived)' : ''}\n`,
  );
  if (record.tags.length > 0) io.stdout(`  tags:     ${record.tags.join(', ')}\n`);
  if (Object.keys(record.fields).length > 0) {
    io.stdout(`  fields:   ${fieldsText(record.fields)}\n`);
  }
  if (record.sprintId) io.stdout(`  sprint:   ${record.sprintId}\n`);
  io.stdout(`  updated:  ${record.updatedAt.toISOString()} by ${record.updatedByName}\n`);
  const links = [
    ...found.linksOut,
    ...found.linksIn.filter((link) => link.linkType !== 'related_to'),
  ];
  if (links.length > 0) {
    io.stdout('  links:\n');
    for (const link of links) io.stdout(linkLine(link));
  }
  if (record.body.trim()) {
    io.stdout(`\n${record.body.trimEnd()}\n`);
  }
  if (history) {
    io.stdout('\nHistory:\n');
    for (const revision of history) {
      io.stdout(
        `  r${revision.revision}  ${revision.changeKind.padEnd(9)} ${revision.createdAt.toISOString()}  ${revision.actorName}${revision.reason ? ` — ${revision.reason}` : ''}\n`,
      );
    }
  }
  return 0;
}

function printWrite(
  io: MemoryCommandIo,
  verb: string,
  record: MemoryRecord,
  json: boolean | undefined,
  extra: Record<string, unknown> = {},
): void {
  if (json) {
    printJson(io, { record: memoryRecordView(record), ...extra });
    return;
  }
  io.stdout(
    `${verb} ${record.type} ${record.id}${record.ref ? ` ${record.ref}` : ''} (revision ${record.revision}): ${record.title}\n`,
  );
}

async function cmdAdd(
  store: MemoryStore,
  positionals: string[],
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  const [rawType, ...titleWords] = positionals;
  const type = recordType(rawType, 'memory add <type>');
  const title = titleWords.join(' ') || values.title;
  if (!title) {
    throw new UsageError('memory add needs a title: unisoul memory add <type> <title>');
  }
  const fields = fieldsFrom(values, type);
  const result = await store.commitChange({
    actor: CLI_MEMORY_ACTOR,
    change: {
      kind: 'create',
      type,
      title,
      ...(values.body !== undefined ? { body: values.body } : {}),
      ...(values.tag ? { tags: values.tag } : {}),
      ...(values.status !== undefined ? { status: values.status } : {}),
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      ...(values.project !== undefined ? { parentProjectId: values.project } : {}),
      ...(values.key !== undefined ? { key: values.key } : {}),
    },
  });
  printWrite(io, 'Added', result.record, values.json);
  return 0;
}

async function cmdUpdate(
  store: MemoryStore,
  id: string | undefined,
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  if (!id) {
    throw new UsageError('memory update needs a record id.');
  }
  const revision = positiveInt(values.revision, '--revision');
  if (revision === undefined || !values.reason) {
    throw new UsageError(
      'memory update needs --revision (the revision you last read) and --reason.',
    );
  }
  const current = (await store.getRecord(id)).record;
  const fields = fieldsFrom(values, current.type);
  const result = await store.commitChange({
    actor: CLI_MEMORY_ACTOR,
    change: {
      kind: 'update',
      id,
      expectedRevision: revision,
      reason: values.reason,
      patch: {
        ...(values.title !== undefined ? { title: values.title } : {}),
        ...(values.body !== undefined ? { body: values.body } : {}),
        ...(values.tag ? { tags: values.tag } : {}),
        ...(values.status !== undefined ? { status: values.status } : {}),
        ...(Object.keys(fields).length > 0 ? { fields } : {}),
        ...(values.key !== undefined ? { key: values.key } : {}),
      },
    },
  });
  printWrite(io, 'Updated', result.record, values.json);
  return 0;
}

async function cmdArchive(
  store: MemoryStore,
  action: 'archive' | 'unarchive',
  id: string | undefined,
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  if (!id || !values.reason) {
    throw new UsageError(`memory ${action} needs a record id and --reason.`);
  }
  const revision = positiveInt(values.revision, '--revision');
  const result = await store.commitChange({
    actor: CLI_MEMORY_ACTOR,
    change: {
      kind: action,
      id,
      reason: values.reason,
      ...(revision !== undefined ? { expectedRevision: revision } : {}),
    },
  });
  printWrite(io, action === 'archive' ? 'Archived' : 'Unarchived', result.record, values.json);
  return 0;
}

async function cmdLink(
  store: MemoryStore,
  positionals: string[],
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  const [fromId, toId] = positionals;
  if (!fromId || !toId) {
    throw new UsageError('memory link needs two record ids: unisoul memory link <from> <to>');
  }
  const linkType = (values['link-type'] ?? 'contains') as MemoryLinkType;
  if (!(MEMORY_LINK_TYPES as readonly string[]).includes(linkType)) {
    throw new UsageError(`--link-type must be one of: ${MEMORY_LINK_TYPES.join(', ')}.`);
  }
  const result = await store.commitChange({
    actor: CLI_MEMORY_ACTOR,
    change: {
      kind: 'link',
      fromId,
      toId,
      linkType,
      ...(values.reason !== undefined ? { reason: values.reason } : {}),
      ...(values['replace-parent'] ? { replaceParent: true } : {}),
      ...(values.status !== undefined ? { status: values.status } : {}),
    },
  });
  const link = result.link!;
  if (values.json) {
    printJson(io, {
      link: {
        id: link.id,
        from_id: link.fromId,
        to_id: link.toId,
        link_type: link.linkType,
        reason: link.reason,
      },
      ...(result.replacedLink ? { replaced_link_id: result.replacedLink.id } : {}),
    });
    return 0;
  }
  io.stdout(`Linked ${link.fromId} ${link.linkType} ${link.toId}\n`);
  if (result.replacedLink) {
    io.stdout(`  moved from project ${result.replacedLink.fromId}\n`);
  }
  return 0;
}

async function cmdSprints(
  store: MemoryStore,
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  const sprints = await store.listSprints(values.project ?? null, {
    includeArchived: values.archived === true,
    ...(values.project === undefined ? { scope: 'all' as const } : {}),
    ...(values.status !== undefined ? { status: values.status } : {}),
  });
  if (values.json) {
    printJson(io, { sprints: sprints.map(sprintWithCountsView) });
    return 0;
  }
  for (const sprint of sprints) {
    const where = sprint.projectId ? `project ${sprint.projectId}` : 'workspace';
    io.stdout(
      `${sprint.id}  ${sprint.label ?? sprint.status}  ${sprint.name}  (${where}, ${sprint.counts.done}/${sprint.counts.total} done)\n`,
    );
  }
  if (sprints.length === 0) io.stdout('No sprints yet.\n');
  return 0;
}

async function cmdBoard(
  store: MemoryStore,
  sprint: string | undefined,
  values: MemoryCommandValues,
  io: MemoryCommandIo,
): Promise<number> {
  const isId = sprint !== undefined && /^[0-9a-f-]{36}$/i.test(sprint);
  const board = await store.getBoard({
    ...(isId ? { sprintId: sprint } : { sprint: sprint ?? 'current' }),
    ...(values.project !== undefined ? { projectId: values.project } : {}),
  });
  if (values.json) {
    printJson(io, boardView(board));
    return 0;
  }
  io.stdout(`${board.sprint.name} (${board.sprint.label ?? board.sprint.status})\n`);
  for (const column of board.columns) {
    if (column.tasks.length === 0) continue;
    io.stdout(`\n${column.status} (${column.tasks.length})\n`);
    for (const { task, project } of column.tasks) {
      io.stdout(
        `  ${task.ref ?? task.id}  ${task.title}${project ? `  [${project.title}]` : ''}\n`,
      );
    }
  }
  return 0;
}

/** `unisoul memory <action> ...`. Opens the store for the one command and closes it. */
export async function cmdMemory(
  positionals: string[],
  values: MemoryCommandValues,
  io: MemoryCommandIo,
  openStore: (path: string, readOnly?: boolean) => MemoryStore = (path, readOnly) =>
    new SqliteMemoryStore({
      path,
      readOnly,
      defaultActor: CLI_MEMORY_ACTOR,
      // Owner-only inside the library root; a --db path elsewhere is left alone.
      privateFiles:
        isUnderUnisoulHome(path, memoryHomeEnv(values, io)) || isDefaultMemoryDbPath(path),
    }),
): Promise<number> {
  const [action, ...rest] = positionals;
  const known = [
    'list',
    'search',
    'show',
    'add',
    'update',
    'write',
    'archive',
    'unarchive',
    'link',
    'sprints',
    'board',
    'export',
    'import',
  ];
  if (!action || !known.includes(action)) {
    throw new UsageError(`memory takes ${known.filter((name) => name !== 'write').join(', ')}.`);
  }
  if (action === 'search' && rest.length === 0) {
    throw new UsageError('memory search needs a query: unisoul memory search <text>');
  }
  const path = memoryDbPath(values, io);
  if (action === 'export' || action === 'import') {
    if (!values.vault?.trim() || rest.length > 0) {
      throw new UsageError('Use memory ' + action + ' --vault <dir>.');
    }
    if (action === 'export' && values.apply) throw new UsageError('--apply is for memory import.');
    const root = resolve(io.cwd, values.vault);
    const database = await stat(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return null;
    });
    const readStore = database ? openStore(path, true) : new InMemoryMemoryStore();
    try {
      if (action === 'export') {
        const { exported, files, external, unavailable } = await exportVault(readStore, root);
        if (values.json) {
          printJson(io, {
            exported,
            files,
            ...(external > 0 ? { external } : {}),
            ...(unavailable.length > 0 ? { unavailable } : {}),
          });
          return 0;
        }
        io.stdout(
          'Exported ' +
            exported +
            ' record(s) and ' +
            files +
            ' File(s)' +
            (external > 0 ? ', and listed ' + external + ' external File(s)' : '') +
            '.\n',
        );
        for (const name of unavailable) {
          io.stdout('  content missing, details only: ' + JSON.stringify(name) + '\n');
        }
        return 0;
      }
      const apply = values.apply === true;
      const { summary, hasChanges, ...plan } = await planVault(
        readStore,
        root,
        vaultReason(apply, values.reason),
      );
      if (apply && hasChanges) {
        const writeStore = openStore(path);
        try {
          await plan.apply(writeStore, CLI_MEMORY_ACTOR);
        } finally {
          await writeStore.close();
        }
      }
      if (values.json) {
        printJson(io, { applied: apply, ...summary });
        return 0;
      }
      io.stdout(apply ? 'Applied vault import.\n' : 'Dry run. No records written.\n');
      const { files, cite, notes, ...records } = summary;
      const printList = (label: string, names: readonly string[]) => {
        io.stdout(label + ': ' + names.length + '\n');
        if (label.endsWith('unchanged')) return;
        for (const name of names) io.stdout('  ' + JSON.stringify(name) + '\n');
      };
      for (const [label, names] of Object.entries(records)) printList(label, names);
      for (const [label, names] of [...Object.entries(files), ['cite', cite] as const]) {
        if (names.length > 0) printList(label === 'cite' ? label : 'files ' + label, names);
      }
      for (const note of notes) io.stdout('note: ' + note + '\n');
      return 0;
    } finally {
      await readStore.close();
    }
  }
  if (values.vault !== undefined || values.apply) {
    throw new UsageError('--vault and --apply are for memory export/import.');
  }
  const store = openStore(path);
  try {
    switch (action) {
      case 'list':
        return await cmdList(store, undefined, values, io);
      case 'search':
        return await cmdList(store, rest.join(' '), values, io);
      case 'show':
        return await cmdShow(store, rest[0], values, io);
      case 'add':
        return await cmdAdd(store, rest, values, io);
      case 'update':
      case 'write':
        return await cmdUpdate(store, rest[0], values, io);
      case 'archive':
      case 'unarchive':
        return await cmdArchive(store, action, rest[0], values, io);
      case 'sprints':
        return await cmdSprints(store, values, io);
      case 'board':
        return await cmdBoard(store, rest[0], values, io);
      default:
        return await cmdLink(store, rest, values, io);
    }
  } finally {
    await store.close();
  }
}
