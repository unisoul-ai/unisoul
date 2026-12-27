/**
 * The `files/` folder of a vault: each uploaded File's bytes, and one
 * `manifest.json` with everything else about them and every external File. A File never changes, so an
 * import only adds Files, repairs missing content, and archives or unarchives.
 */
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  blobSha256,
  externalFileUrlKey,
  InMemoryMemoryStore,
  MemoryError,
  normalizeFilename,
  normalizeFileSourceUrl,
  normalizeReason,
  WORKSPACE_FILE_LIMITS,
  type FileAddInput,
  type FileLinkInput,
  type MemoryActor,
  type MemoryStore,
  type WorkspaceFile,
} from '@unisoul-ai/memory';
import { UsageError } from './usage.js';
import {
  distinctNames,
  ensureDirectory,
  isSafeFilename,
  portableFilename,
  readBounded,
  writeNew,
} from './vault-io.js';

export const FILES_FOLDER = 'files';
const MANIFEST = 'manifest.json';
const MANIFEST_FORMAT = 'unisoul-files';
/**
 * Version 2 has external Files, which a version 1 reader refuses. A vault without
 * any is still written as version 1, so an older CLI can import it.
 */
const MANIFEST_VERSIONS = { uploaded: 1, external: 2 } as const;
const MANIFEST_MAX_BYTES = 64 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** One File in the manifest. */
interface ManifestFile {
  /** Its name in `files/`, or null when its content could not be exported or is hosted elsewhere. */
  path: string | null;
  /** Its id in the workspace it came from. */
  id: string;
  /** Only `external` is written; left out, the File is uploaded. */
  storage_kind?: 'uploaded' | 'external';
  /** Null for an external File, like `size_bytes`. */
  sha256: string | null;
  size_bytes: number | null;
  filename: string;
  mime_type: string;
  source_url: string | null;
  /** Where it is hosted. An uploaded File only has the ones that are set. */
  host_provider?: string | null;
  host_location?: string | null;
  external_id?: string | null;
  title: string | null;
  summary: string | null;
  tags: string[];
  created_at: string;
  created_by: string;
  archived: { at: string; by: string | null; reason: string | null } | null;
}

/** Every File in the workspace, archived ones included. */
export async function allFiles(store: MemoryStore): Promise<WorkspaceFile[]> {
  const files: WorkspaceFile[] = [];
  let cursor: string | null = null;
  do {
    const page = await store.listFiles({ includeArchived: true, limit: 100, cursor });
    files.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return files;
}

function isUnavailable(error: unknown): boolean {
  return error instanceof MemoryError && error.code === 'file_content_unavailable';
}

export interface FilesExport {
  /** Files with their bytes in the vault. */
  exported: number;
  /** External Files: only in the manifest, because there are no bytes to write. */
  external: number;
  /** Files whose content the workspace has lost. Only their details are exported. */
  unavailable: string[];
  /** File id to its path in the vault. */
  paths: Map<string, string>;
}

export async function exportFiles(store: MemoryStore, root: string): Promise<FilesExport> {
  const files = await allFiles(store);
  const folder = join(root, FILES_FOLDER);
  await ensureDirectory(folder);
  const names = distinctNames(
    files.flatMap(({ id, filename, sha256 }) =>
      sha256 === null
        ? []
        : [
            {
              id,
              // Stores check the name when a File is added. Check again before using it as a path.
              name: portableFilename(normalizeFilename(filename)),
              suffix: sha256,
            },
          ],
    ),
    [MANIFEST],
  );
  const result: FilesExport = { exported: 0, external: 0, unavailable: [], paths: new Map() };
  const manifest: ManifestFile[] = [];
  for (const file of files) {
    const external = file.storageKind === 'external';
    let path: string | null = names.get(file.id) ?? null;
    if (path !== null) {
      try {
        await writeNew(join(folder, path), (await store.getFileContent(file.id)).bytes);
        result.exported++;
        result.paths.set(file.id, `${FILES_FOLDER}/${path}`);
      } catch (error) {
        if (!isUnavailable(error)) throw error;
        result.unavailable.push(file.filename);
        path = null;
      }
    }
    if (external) result.external++;
    manifest.push({
      path,
      id: file.id,
      ...(external ? { storage_kind: file.storageKind } : {}),
      sha256: file.sha256,
      size_bytes: file.sizeBytes,
      filename: file.filename,
      mime_type: file.mimeType,
      source_url: file.sourceUrl,
      ...(external || file.hostProvider ? { host_provider: file.hostProvider } : {}),
      ...(external || file.hostLocation ? { host_location: file.hostLocation } : {}),
      ...(external || file.externalId ? { external_id: file.externalId } : {}),
      title: file.title,
      summary: file.summary,
      tags: [...file.tags],
      created_at: file.createdAt.toISOString(),
      created_by: file.createdByName,
      archived: file.archivedAt && {
        at: file.archivedAt.toISOString(),
        by: file.archivedByName,
        reason: file.archivedReason,
      },
    });
  }
  await writeNew(
    join(folder, MANIFEST),
    JSON.stringify(
      {
        format: MANIFEST_FORMAT,
        version: MANIFEST_VERSIONS[result.external > 0 ? 'external' : 'uploaded'],
        files: manifest,
      },
      null,
      2,
    ) + '\n',
  );
  return result;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `url:` and the address external Files are matched by, or null. */
function urlKey(sourceUrl: unknown): string | null {
  return typeof sourceUrl === 'string' && URL.canParse(sourceUrl.trim())
    ? `url:${normalizeFileSourceUrl(sourceUrl)}`
    : null;
}

const urlKeyOf = (file: ManifestFile): string | null =>
  file.storage_kind === 'external' ? urlKey(file.source_url) : null;

/**
 * What tells the Files of a workspace apart: the hash, or for an external File
 * its address, or its id when it only has a location.
 */
function keyOfStored(file: WorkspaceFile): string {
  const url = externalFileUrlKey(file);
  return file.sha256 ?? (url === null ? `id:${file.id}` : `url:${url}`);
}

function parseManifest(text: string): ManifestFile[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new UsageError('It is not valid JSON.');
  }
  if (!isMapping(data) || data.format !== MANIFEST_FORMAT || !Array.isArray(data.files)) {
    throw new UsageError('It is not a Files manifest.');
  }
  const versions: unknown[] = Object.values(MANIFEST_VERSIONS);
  if (!versions.includes(data.version)) {
    throw new UsageError(`Its version is not ${versions.join(' or ')}. Update the CLI.`);
  }
  const seen = new Set<unknown>();
  return data.files.map((raw: unknown, index) => {
    const bad = (what: string) => new UsageError(`files[${index}] ${what}.`);
    if (!isMapping(raw)) throw bad('must be a mapping');
    const file = raw as unknown as ManifestFile;
    if (typeof file.id !== 'string' || !UUID.test(file.id)) throw bad('needs its id');
    if (file.storage_kind === 'external') {
      if (file.path !== null || file.sha256 !== null || file.size_bytes !== null) {
        throw bad('is external, so its path, sha256 and size_bytes must be null');
      }
    } else if (file.storage_kind !== undefined && file.storage_kind !== 'uploaded') {
      throw bad('needs a storage_kind of uploaded or external');
    } else if (typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256)) {
      throw bad('needs its sha256');
    }
    if (file.path !== null) {
      // Only a name directly in files/, so a manifest cannot reach outside it.
      if (typeof file.path !== 'string' || file.path === MANIFEST || !isSafeFilename(file.path)) {
        throw bad('has a path that is not a plain file name');
      }
    }
    if (
      file.archived !== null &&
      (!isMapping(file.archived) ||
        (file.archived.reason !== null && typeof file.archived.reason !== 'string'))
    ) {
      throw bad('needs archived: null, or when, by whom and why');
    }
    for (const key of [file.id, file.sha256, file.path, urlKeyOf(file)]) {
      if (key !== null && seen.has(key)) throw bad('repeats an id, sha256, path or source_url');
      seen.add(key);
    }
    return file;
  });
}

function linkInput(file: ManifestFile): FileLinkInput & { mimeType: string } {
  return {
    filename: file.filename,
    mimeType: file.mime_type,
    sourceUrl: file.source_url,
    hostProvider: file.host_provider,
    hostLocation: file.host_location,
    externalId: file.external_id,
    title: file.title,
    summary: file.summary,
    tags: file.tags,
  };
}

const addInput = (file: ManifestFile, content: Uint8Array): FileAddInput => ({
  ...linkInput(file),
  content,
});

/** Whether the workspace's File says something else. A host field the vault leaves out is no claim. */
function hasOtherDetails(file: ManifestFile, stored: WorkspaceFile): boolean {
  const hosting: Array<[string | null | undefined, string | null]> = [
    [file.host_provider, stored.hostProvider],
    [file.host_location, stored.hostLocation],
    [file.external_id, stored.externalId],
  ];
  return (
    hosting.some(([ours, theirs]) => ours != null && ours !== theirs) ||
    !isDeepStrictEqual(
      [file.filename, file.mime_type, file.source_url, file.title, file.summary, file.tags],
      [
        stored.filename,
        stored.mimeType,
        stored.sourceUrl,
        stored.title,
        stored.summary,
        [...stored.tags],
      ],
    )
  );
}

/** What an import does to Files, by path in the vault. */
export interface FilesSummary {
  add: string[];
  /** The workspace has the File but lost its content. */
  restore: string[];
  archive: string[];
  unarchive: string[];
  unchanged: string[];
}

/** A File a record in the vault points at. */
export interface VaultFileTarget {
  /** Names the File during an import: its hash, address or id. */
  key: string;
  /** Its id in this workspace, or null when the import adds it. */
  id: string | null;
  /** Archived while the import writes records, so nothing new can cite it. */
  archived: boolean;
}

/** The Files side of an import: what will change, and which File a reference means. */
export class VaultFiles {
  readonly summary: FilesSummary = {
    add: [],
    restore: [],
    archive: [],
    unarchive: [],
    unchanged: [],
  };
  /** Things the import leaves alone that the person may not expect. */
  readonly notes: string[] = [];
  private readonly entries: ManifestFile[] = [];
  private readonly write: ManifestFile[] = [];
  private readonly archive: ManifestFile[] = [];
  private readonly unarchive: string[] = [];
  private readonly targets = new Map<string, VaultFileTarget>();
  /** Key by the File's id, in the vault and in the workspace. The vault's come first. */
  private readonly keys = new Map<string, string>();
  private readonly entryKeys = new Map<ManifestFile, string>();

  private constructor(private readonly root: string) {}

  private name(file: ManifestFile): string {
    if (file.storage_kind === 'external') return `${file.filename} (external)`;
    return `${FILES_FOLDER}/${file.path ?? file.filename}`;
  }

  private async bytes(file: ManifestFile): Promise<Buffer | null> {
    if (file.path === null) return null;
    const bytes = await readBounded(
      join(this.root, FILES_FOLDER, file.path),
      WORKSPACE_FILE_LIMITS.bytesMax,
      { notRegular: 'Expected a regular file.', tooLarge: 'A File can be at most 25 MiB.' },
    ).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (bytes && blobSha256(bytes) !== file.sha256) {
      throw new UsageError(
        'The content does not match the sha256 in the manifest. Files never change: restore the original, or add the new version as a new File.',
      );
    }
    return bytes;
  }

  static async plan(store: MemoryStore, root: string): Promise<VaultFiles> {
    const plan = new VaultFiles(root);
    const stored = new Map<string, WorkspaceFile>();
    for (const file of await allFiles(store)) {
      const key = keyOfStored(file);
      stored.set(key, file);
      plan.keys.set(file.id, key);
      plan.targets.set(key, { key, id: file.id, archived: file.archivedAt !== null });
    }
    await plan.readManifest();
    plan.matchEntries(stored);
    for (const file of plan.entries) {
      const key = plan.entryKeys.get(file)!;
      plan.keys.set(file.id, key);
      try {
        await plan.planFile(store, file, stored.get(key));
      } catch (error) {
        const message = `${JSON.stringify(plan.name(file))}: ${error instanceof Error ? error.message : String(error)}`;
        if (error instanceof MemoryError) {
          throw new MemoryError(error.code, message, error.details);
        }
        throw new UsageError(message);
      }
    }
    return plan;
  }

  /**
   * Give each entry its key. An external File with only a location has nothing
   * unique about it: it is the workspace's File with the same id, or else one
   * that has the same name and place, so importing a vault twice adds it once.
   */
  private matchEntries(stored: ReadonlyMap<string, WorkspaceFile>): void {
    const places: ManifestFile[] = [];
    const taken = new Set<string>();
    for (const file of this.entries) {
      const own = file.sha256 ?? urlKeyOf(file);
      const key = own ?? `id:${file.id}`;
      if (own === null && !stored.has(key)) {
        places.push(file);
        continue;
      }
      this.entryKeys.set(file, key);
      taken.add(key);
    }
    for (const file of places) {
      const same = [...stored].find(
        ([key, other]) =>
          key.startsWith('id:') &&
          !taken.has(key) &&
          other.filename === file.filename &&
          other.hostLocation === file.host_location &&
          other.hostProvider === (file.host_provider ?? null) &&
          other.externalId === (file.external_id ?? null),
      );
      const key = same ? same[0] : `id:${file.id}`;
      this.entryKeys.set(file, key);
      taken.add(key);
    }
  }

  private async readManifest(): Promise<void> {
    const folder = join(this.root, FILES_FOLDER);
    const info = await lstat(folder).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (!info) return;
    if (!info.isDirectory()) {
      this.notes.push(`${FILES_FOLDER}: ignored, not a real folder.`);
      return;
    }
    const names = (await readdir(folder)).sort();
    if (names.includes(MANIFEST)) {
      try {
        const bytes = await readBounded(join(folder, MANIFEST), MANIFEST_MAX_BYTES, {
          notRegular: 'Expected a regular file.',
          tooLarge: 'It is too large.',
        });
        this.entries.push(...parseManifest(bytes.toString('utf8')));
      } catch (error) {
        throw new UsageError(`"${FILES_FOLDER}/${MANIFEST}": ${(error as Error).message}`);
      }
    }
    const listed = new Set(this.entries.map(({ path }) => path?.normalize('NFC')));
    for (const name of names) {
      if (name === MANIFEST || name.startsWith('.') || listed.has(name.normalize('NFC'))) continue;
      this.notes.push(`${FILES_FOLDER}/${name}: ignored, not in ${MANIFEST}.`);
    }
  }

  private async planFile(
    store: MemoryStore,
    file: ManifestFile,
    stored: WorkspaceFile | undefined,
  ): Promise<void> {
    const name = this.name(file);
    const key = this.entryKeys.get(file)!;
    const external = file.storage_kind === 'external';
    // Checked even when the workspace has the File, so a changed one is never passed over.
    const bytes = await this.bytes(file);
    if (file.archived?.reason != null) normalizeReason(file.archived.reason, true);
    if (!stored) {
      if (!bytes && !external) {
        if (file.path !== null) {
          throw new UsageError('The file is missing, and this workspace does not have it.');
        }
        this.notes.push(`${name}: not added, its content was missing when it was exported.`);
        return;
      }
      // The engine's own checks, against a store that is thrown away.
      const scratch = new InMemoryMemoryStore();
      try {
        if (bytes) await scratch.addFile(addInput(file, bytes));
        else await scratch.linkFile(linkInput(file));
      } finally {
        await scratch.close();
      }
      this.write.push(file);
      this.summary.add.push(name);
      this.targets.set(key, { key, id: null, archived: false });
      if (file.archived) this.planArchive(file);
      return;
    }

    let changes = false;
    const available =
      external ||
      (await store.getFileContent(stored.id).then(
        () => true,
        (error: unknown) => {
          if (isUnavailable(error)) return false;
          throw error;
        },
      ));
    if (!available) {
      if (bytes) {
        this.write.push(file);
        this.summary.restore.push(name);
        changes = true;
      } else {
        this.notes.push(`${name}: its content is missing here and in the vault.`);
      }
    }
    if (hasOtherDetails(file, stored)) {
      this.notes.push(`${name}: the workspace has this File with other details, which it keeps.`);
    }
    if (file.archived && !stored.archivedAt) {
      this.planArchive(file);
      changes = true;
    } else if (!file.archived && stored.archivedAt) {
      this.unarchive.push(stored.id);
      this.summary.unarchive.push(name);
      this.targets.get(key)!.archived = false;
      changes = true;
    }
    if (!changes) this.summary.unchanged.push(name);
  }

  private planArchive(file: ManifestFile): void {
    this.archive.push(file);
    this.summary.archive.push(this.name(file));
  }

  get hasChanges(): boolean {
    return this.write.length + this.archive.length + this.unarchive.length > 0;
  }

  /** The File with this id, in the vault or else in the workspace. */
  byId(id: string): VaultFileTarget | null {
    const key = this.keys.get(id.toLowerCase());
    return key === undefined ? null : this.byKey(key);
  }

  byKey(key: string): VaultFileTarget | null {
    return this.targets.get(key) ?? null;
  }

  private entry(key: string): ManifestFile | undefined {
    return this.entries.find((file) => this.entryKeys.get(file) === key);
  }

  /**
   * The key of the File a record's front matter means, or null when neither the
   * vault nor the workspace knows it. The first of these that is given decides:
   * the hash, the path in the vault, the id, then the address.
   */
  keyOf(cited: { path: unknown; sha256: unknown; id: unknown; sourceUrl: unknown }): string | null {
    const { path, sha256, id, sourceUrl } = cited;
    let key: string | null = null;
    if (sha256 !== null) {
      key = typeof sha256 === 'string' ? sha256 : null;
    } else if (path !== null) {
      key =
        this.entries.find((file) => file.path !== null && this.name(file) === path)?.sha256 ?? null;
    } else {
      // An id only means something where it came from; the address goes everywhere.
      key = (typeof id === 'string' && this.keys.get(id.toLowerCase())) || urlKey(sourceUrl);
    }
    return key !== null && (this.targets.has(key) || this.entry(key)) ? key : null;
  }

  /** How to show the File with this key. */
  nameOf(key: string): string {
    const file = this.entry(key);
    return file ? this.name(file) : key;
  }

  /** Add, repair and unarchive Files. Runs before records are written. */
  async applyBefore(store: MemoryStore, actor: MemoryActor): Promise<void> {
    for (const file of this.write) {
      const target = this.targets.get(this.entryKeys.get(file)!)!;
      if (file.storage_kind === 'external') {
        target.id = (await store.linkFile(linkInput(file), { actor })).file.id;
        continue;
      }
      // Read and checked again: the plan does not hold on to the content.
      const bytes = await this.bytes(file);
      if (!bytes) throw new UsageError(`${this.name(file)} was removed during the import.`);
      target.id = (await store.addFile(addInput(file, bytes), { actor })).file.id;
    }
    for (const fileId of this.unarchive) await store.unarchiveFile({ fileId }, { actor });
  }

  /** Archive Files. Runs last, because nothing can start citing an archived File. */
  async applyAfter(store: MemoryStore, actor: MemoryActor, reason: string): Promise<void> {
    for (const file of this.archive) {
      const fileId = this.targets.get(this.entryKeys.get(file)!)!.id!;
      if ((await store.getFile(fileId)).archivedAt) continue;
      await store.archiveFile({ fileId, reason: file.archived!.reason ?? reason }, { actor });
    }
  }
}
