/**
 * Where the bytes of workspace Files live. A blob is addressed by its workspace
 * and the SHA-256 of its content, so it can never change under its address. The
 * database keeps the File's metadata; a blob store keeps only bytes.
 */
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Awaitable } from './backend.js';

export interface BlobRef {
  /** Lower-case uuid. Blobs are never shared between workspaces. */
  workspaceId: string;
  /** SHA-256 of the bytes, 64 lower-case hex characters. */
  sha256: string;
}

/**
 * The byte storage a store of Files plugs in: a folder, Azure Blob Storage, S3.
 * `runBlobStoreConformance` checks an implementation against this contract.
 */
export interface BlobStore {
  /**
   * Store the bytes under their address. Refuses bytes that do not hash to
   * `ref.sha256`. Storing a blob that is already there succeeds, and two callers
   * may store the same one at once. A reader never sees part of a blob.
   */
  put(ref: BlobRef, bytes: Uint8Array): Awaitable<void>;
  /** The bytes, or null when there is no such blob. */
  get(ref: BlobRef): Awaitable<Uint8Array | null>;
  has(ref: BlobRef): Awaitable<boolean>;
  /**
   * Where the blob is on this machine, or null when there is no such blob. Only for
   * a store that keeps each blob as a plain local file.
   */
  localPath?(ref: BlobRef): Awaitable<string | null>;
  /**
   * Remove a blob. A missing one is not an error. The engine never calls this:
   * archiving a File keeps its bytes. It is for a host's own clean-up, which must
   * first check that no File row in the workspace, archived included, has the
   * hash, while no File is being added. Optional, because a store may be
   * write-once.
   */
  delete?(ref: BlobRef): Awaitable<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function blobSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Check a blob address, so a store can build a path or key from its two parts.
 * Throws for anything but a lower-case uuid and a lower-case hex SHA-256.
 */
export function assertBlobRef(ref: BlobRef): void {
  if (!UUID.test(ref.workspaceId) || !SHA256.test(ref.sha256)) {
    throw new Error('A blob address needs a workspace id (uuid) and a SHA-256 (hex).');
  }
}

function assertBlob(ref: BlobRef, bytes: Uint8Array): void {
  assertBlobRef(ref);
  if (blobSha256(bytes) !== ref.sha256) {
    throw new Error('The bytes do not match the blob address.');
  }
}

/** Blobs in process memory. For tests and short-lived embeds. */
export class MemoryBlobStore implements BlobStore {
  private readonly blobs = new Map<string, Uint8Array>();

  private key(ref: BlobRef): string {
    assertBlobRef(ref);
    return `${ref.workspaceId}/${ref.sha256}`;
  }

  // Copies on the way in and out so callers can never change stored bytes.
  put(ref: BlobRef, bytes: Uint8Array): void {
    assertBlob(ref, bytes);
    this.blobs.set(this.key(ref), Uint8Array.from(bytes));
  }

  get(ref: BlobRef): Uint8Array | null {
    const found = this.blobs.get(this.key(ref));
    return found ? Uint8Array.from(found) : null;
  }

  has(ref: BlobRef): boolean {
    return this.blobs.has(this.key(ref));
  }

  delete(ref: BlobRef): void {
    this.blobs.delete(this.key(ref));
  }
}

export interface LocalBlobStoreOptions {
  /** The folder. Created on the first write. */
  dir: string;
  /** Make the folders 0700 and the blobs 0600. Default true. */
  privateFiles?: boolean;
  /** Refuse writes and deletes. */
  readOnly?: boolean;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/**
 * Blobs as files: `<dir>/<workspace id>/<first 2 hex digits>/<sha256>`. The path
 * comes only from the checked address, never from a file name someone chose.
 * Each blob is written to a temporary file and renamed into place.
 */
export class LocalBlobStore implements BlobStore {
  readonly dir: string;
  private readonly privateFiles: boolean;
  private readonly readOnly: boolean;

  constructor(options: LocalBlobStoreOptions) {
    this.dir = resolve(options.dir);
    this.privateFiles = options.privateFiles !== false;
    this.readOnly = options.readOnly === true;
  }

  private folder(ref: BlobRef): string {
    assertBlobRef(ref);
    return join(this.dir, ref.workspaceId, ref.sha256.slice(0, 2));
  }

  /** Where a blob is on disk, whether or not it exists. */
  pathOf(ref: BlobRef): string {
    return join(this.folder(ref), ref.sha256);
  }

  async localPath(ref: BlobRef): Promise<string | null> {
    return (await this.has(ref)) ? this.pathOf(ref) : null;
  }

  private assertWritable(): void {
    if (this.readOnly) throw new Error('This blob store is read-only.');
  }

  async put(ref: BlobRef, bytes: Uint8Array): Promise<void> {
    this.assertWritable();
    assertBlob(ref, bytes);
    const path = this.pathOf(ref);
    // A damaged blob is replaced; a good one is left alone.
    const existing = await this.get(ref);
    if (existing && blobSha256(existing) === ref.sha256) return;
    const folder = this.folder(ref);
    await mkdir(folder, { recursive: true, ...(this.privateFiles ? { mode: 0o700 } : {}) });
    if (this.privateFiles) {
      // The top folder may have been there already, with wider permissions.
      await chmod(this.dir, 0o700).catch(() => {
        // Windows and some file systems do not support POSIX modes.
      });
    }
    const temporary = join(folder, `.${ref.sha256}.${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, 'wx', this.privateFiles ? 0o600 : 0o644);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, path);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async get(ref: BlobRef): Promise<Uint8Array | null> {
    try {
      return await readFile(this.pathOf(ref));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async has(ref: BlobRef): Promise<boolean> {
    try {
      return (await stat(this.pathOf(ref))).isFile();
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async delete(ref: BlobRef): Promise<void> {
    this.assertWritable();
    await rm(this.pathOf(ref), { force: true });
  }
}
