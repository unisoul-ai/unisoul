/** Reading, writing and naming files in a vault, without following symlinks. */
import { constants } from 'node:fs';
import { lstat, mkdir, open, writeFile } from 'node:fs/promises';
import { dirname, extname } from 'node:path';
import { UsageError } from './usage.js';

// Check the vault root or a directory inside it, without following its symlink.
export async function checkDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) {
    throw new UsageError('Vault paths must use real directories, without symlinks.');
  }
}

/** Make a folder unless it exists. Its parent must exist. */
export async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  await checkDirectory(path);
}

/** Write a file that must not exist yet, readable only by its owner. */
export async function writeNew(path: string, content: string | Uint8Array): Promise<void> {
  await writeFile(path, content, { flag: 'wx', mode: 0o600 });
}

/** The bytes of a regular file of at most `max` bytes. */
export async function readBounded(
  path: string,
  max: number,
  messages: { notRegular: string; tooLarge: string },
): Promise<Buffer> {
  await checkDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new UsageError(messages.notRegular);
    if (info.size > max) throw new UsageError(messages.tooLarge);
    // One byte more than expected, to notice a file that is still growing.
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > info.size) throw new UsageError('The file changed while it was read. Try again.');
    return bytes.subarray(0, length);
  } finally {
    await file.close();
  }
}

/** Names Windows keeps for devices, with or without an extension. */
const DEVICE_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

function truncateBytes(text: string, max: number): string {
  let out = '';
  let size = 0;
  for (const character of text) {
    size += Buffer.byteLength(character);
    if (size > max) break;
    out += character;
  }
  return out;
}

function splitExtension(name: string): [stem: string, extension: string] {
  const extension = extname(name);
  return Buffer.byteLength(extension) > 20
    ? [name, '']
    : [name.slice(0, name.length - extension.length), extension];
}

/** The name with everything replaced that a common file system refuses, or that hides it. */
function safeFilename(filename: string): string {
  const safe = filename
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/, '_');
  return DEVICE_NAME.test(safe) ? `_${safe}` : safe;
}

/** A name that is safe to join to a folder as it is. */
export function isSafeFilename(name: string): boolean {
  return name !== '' && Buffer.byteLength(name) <= 255 && safeFilename(name) === name;
}

/**
 * A stored file name that every common file system takes. The real name is in
 * the manifest, so nothing is lost. Leaves room for `withSuffix`.
 */
export function portableFilename(filename: string): string {
  const [stem, extension] = splitExtension(safeFilename(filename));
  return truncateBytes(stem, 160) + extension;
}

/** `report.pdf` with `ab12` is `report-ab12.pdf`. */
export function withSuffix(filename: string, suffix: string): string {
  const [stem, extension] = splitExtension(filename);
  return `${stem}-${suffix}${extension}`;
}

/** A title as a folder name, or '' when no letter or digit is left. */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-');
  return truncateBytes(slug, 80).replace(/^-+|-+$/g, '');
}

/**
 * One distinct name per item, also where file names ignore case. A name only one
 * item has is used as it is. Items that share one all get the start of their
 * hash or id, so the result does not depend on their order.
 */
export function distinctNames(
  items: ReadonlyArray<{ id: string; name: string; suffix: string }>,
  reserved: readonly string[] = [],
): Map<string, string> {
  const fold = (name: string) => name.normalize('NFC').toLowerCase();
  const taken = new Set(reserved.map(fold));
  const counts = new Map<string, number>();
  for (const { name } of items) counts.set(fold(name), (counts.get(fold(name)) ?? 0) + 1);
  const out = new Map<string, string>();
  const shared = items.filter(({ id, name }) => {
    const key = fold(name);
    if (!name || counts.get(key)! > 1 || taken.has(key) || DEVICE_NAME.test(name)) return true;
    out.set(id, name);
    return false;
  });
  for (const name of out.values()) taken.add(fold(name));
  for (const { id, name, suffix } of shared.sort((a, b) => (a.suffix < b.suffix ? -1 : 1))) {
    const options = [suffix.slice(0, 8), suffix].map((part) =>
      name ? withSuffix(name, part) : part,
    );
    const free = options.find((option) => !taken.has(fold(option))) ?? options[1]!;
    taken.add(fold(free));
    out.set(id, free);
  }
  return out;
}
