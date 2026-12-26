/**
 * The `files/` folder of a vault: each workspace File's bytes, and one
 * `manifest.json` with everything else about them. A File never changes, so an
 * import only adds Files, repairs missing content, and archives or unarchives.
 */
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  blobSha256,
  InMemoryMemoryStore,
  MemoryError,
  normalizeFilename,
  normalizeReason,
  WORKSPACE_FILE_LIMITS,
  type FileAddInput,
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
const MANIFEST_VERSION = 1;
const MANIFEST_MAX_BYTES = 64 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** One File in the manifest. */
interface ManifestFile {
  /** Its name in `files/`, or null when its content could not be exported. */
  path: string | null;
  /** Its id in the workspace it came from. */
  id: string;
  sha256: string;
  size_bytes: number;
  filename: string;
  mime_type: string;
  source_url: string | null;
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
    files.map(({ id, filename, sha256 }) => ({
      id,
      // Stores check the name when a File is added. Check again before using it as a path.
      name: portableFilename(normalizeFilename(filename)),
      suffix: sha256,
    })),
    [MANIFEST],
  );
  const result: FilesExport = { exported: 0, unavailable: [], paths: new Map() };
  const manifest: ManifestFile[] = [];
  for (const file of files) {
    let path: string | null = names.get(file.id)!;
    try {
      await writeNew(join(folder, path), (await store.getFileContent(file.id)).bytes);
      result.exported++;
      result.paths.set(file.id, `${FILES_FOLDER}/${path}`);
    } catch (error) {
      if (!isUnavailable(error)) throw error;
      result.unavailable.push(file.filename);
      path = null;
    }
    manifest.push({
      path,
      id: file.id,
      sha256: file.sha256,
      size_bytes: file.sizeBytes,
      filename: file.filename,
      mime_type: file.mimeType,
      source_url: file.sourceUrl,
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
      { format: MANIFEST_FORMAT, version: MANIFEST_VERSION, files: manifest },
      null,
      2,
    ) + '\n',
  );
  return result;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  if (data.version !== MANIFEST_VERSION) {
    throw new UsageError(`Its version is not ${MANIFEST_VERSION}. Update the CLI.`);
  }
  const seen = new Set<unknown>();
  return data.files.map((raw: unknown, index) => {
    const bad = (what: string) => new UsageError(`files[${index}] ${what}.`);
    if (!isMapping(raw)) throw bad('must be a mapping');
    const file = raw as unknown as ManifestFile;
    if (typeof file.id !== 'string' || !UUID.test(file.id)) throw bad('needs its id');
    if (typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256)) {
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
    for (const key of [file.id, file.sha256, file.path]) {
      if (key !== null && seen.has(key)) throw bad('repeats an id, sha256 or path');
      seen.add(key);
    }
    return file;
  });
}

function addInput(file: ManifestFile, content: Uint8Array): FileAddInput {
  return {
    filename: file.filename,
    mimeType: file.mime_type,
    content,
    sourceUrl: file.source_url,
    title: file.title,
    summary: file.summary,
    tags: file.tags,
  };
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
  sha256: string;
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
  /** sha256 by the File's id, in the vault and in the workspace. The vault's come first. */
  private readonly hashes = new Map<string, string>();

  private constructor(private readonly root: string) {}

  private name(file: ManifestFile): string {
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
      stored.set(file.sha256, file);
      plan.hashes.set(file.id, file.sha256);
      plan.targets.set(file.sha256, {
        sha256: file.sha256,
        id: file.id,
        archived: file.archivedAt !== null,
      });
    }
    await plan.readManifest();
    for (const file of plan.entries) {
      plan.hashes.set(file.id, file.sha256);
      try {
        await plan.planFile(store, file, stored.get(file.sha256));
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
    // Checked even when the workspace has the File, so a changed one is never passed over.
    const bytes = await this.bytes(file);
    if (file.archived?.reason != null) normalizeReason(file.archived.reason, true);
    if (!stored) {
      if (!bytes) {
        if (file.path !== null) {
          throw new UsageError('The file is missing, and this workspace does not have it.');
        }
        this.notes.push(`${name}: not added, its content was missing when it was exported.`);
        return;
      }
      // The engine's own checks, against a store that is thrown away.
      const scratch = new InMemoryMemoryStore();
      try {
        await scratch.addFile(addInput(file, bytes));
      } finally {
        await scratch.close();
      }
      this.write.push(file);
      this.summary.add.push(name);
      this.targets.set(file.sha256, { sha256: file.sha256, id: null, archived: false });
      if (file.archived) this.planArchive(file);
      return;
    }

    let changes = false;
    const available = await store.getFileContent(stored.id).then(
      () => true,
      (error: unknown) => {
        if (isUnavailable(error)) return false;
        throw error;
      },
    );
    if (!available) {
      if (bytes) {
        this.write.push(file);
        this.summary.restore.push(name);
        changes = true;
      } else {
        this.notes.push(`${name}: its content is missing here and in the vault.`);
      }
    }
    if (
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
    ) {
      this.notes.push(`${name}: the workspace has this File with other details, which it keeps.`);
    }
    if (file.archived && !stored.archivedAt) {
      this.planArchive(file);
      changes = true;
    } else if (!file.archived && stored.archivedAt) {
      this.unarchive.push(stored.id);
      this.summary.unarchive.push(name);
      this.targets.get(file.sha256)!.archived = false;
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
    const sha256 = this.hashes.get(id.toLowerCase());
    return sha256 === undefined ? null : (this.targets.get(sha256) ?? null);
  }

  byHash(sha256: string): VaultFileTarget | null {
    return this.targets.get(sha256) ?? null;
  }

  /** The hash of the File at `files/<name>`. */
  hashAt(path: string): string | null {
    return (
      this.entries.find((file) => file.path !== null && this.name(file) === path)?.sha256 ?? null
    );
  }

  /** How to show the File with this hash. */
  nameOf(sha256: string): string {
    const file = this.entries.find((entry) => entry.sha256 === sha256);
    return file ? this.name(file) : sha256;
  }

  /** Whether the vault lists the File, though its content is nowhere to be found. */
  isLost(sha256: string): boolean {
    return !this.targets.has(sha256) && this.entries.some((file) => file.sha256 === sha256);
  }

  /** Add, repair and unarchive Files. Runs before records are written. */
  async applyBefore(store: MemoryStore, actor: MemoryActor): Promise<void> {
    for (const file of this.write) {
      // Read and checked again: the plan does not hold on to the content.
      const bytes = await this.bytes(file);
      if (!bytes) throw new UsageError(`${this.name(file)} was removed during the import.`);
      const added = await store.addFile(addInput(file, bytes), { actor });
      this.targets.get(file.sha256)!.id = added.file.id;
    }
    for (const fileId of this.unarchive) await store.unarchiveFile({ fileId }, { actor });
  }

  /** Archive Files. Runs last, because nothing can start citing an archived File. */
  async applyAfter(store: MemoryStore, actor: MemoryActor, reason: string): Promise<void> {
    for (const file of this.archive) {
      const fileId = this.targets.get(file.sha256)!.id!;
      if ((await store.getFile(fileId)).archivedAt) continue;
      await store.archiveFile({ fileId, reason: file.archived!.reason ?? reason }, { actor });
    }
  }
}
