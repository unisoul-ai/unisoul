import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryMemoryStore,
  LocalBlobStore,
  WORKSPACE_FILE_LIMITS,
  callMemoryTool,
  memoryToolContent,
  type FileAccessResolver,
} from '../src/index.js';
import { expectMemoryError, tempDir } from './helpers.js';

const PIXELS = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]);
const expiresAt = new Date('2026-12-29T00:05:00Z');

function setup(options: ConstructorParameters<typeof InMemoryMemoryStore>[0] = {}) {
  const store = new InMemoryMemoryStore(options);
  const add = async (mimeType: string, content: Uint8Array | string = PIXELS) =>
    (await store.addFile({ filename: 'file', mimeType, content })).file;
  const read = async (id: string, resolveFileAccess?: FileAccessResolver) => {
    const result = await callMemoryTool(
      store,
      'read',
      { action: 'file_content', file_id: id },
      { files: true, ...(resolveFileAccess ? { resolveFileAccess } : {}) },
    );
    if (!result.ok) throw new Error(result.error.message);
    return result;
  };
  const link = vi.fn<FileAccessResolver>((file) => ({
    kind: 'url',
    downloadUrl: `https://files.example.com/${file.id}?token=t`,
    expiresAt,
  }));
  return { store, add, read, link };
}

describe('file_content', () => {
  it('returns text and external Files as before, without asking for a link', async () => {
    const { store, add, read, link } = setup();
    const text = await read((await add('text/csv', 'a,b')).id, link);
    expect(Object.keys(text.payload)).toEqual([
      'action',
      'file',
      'text',
      'offset',
      'total_chars',
      'next_offset',
      'lossy',
    ]);
    expect(text).not.toHaveProperty('images');
    // SVG is text to read, never an image to show.
    const svg = await read((await add('image/svg+xml', '<svg/>')).id, link);
    expect(svg.payload.text).toBe('<svg/>');

    const fetched = vi.spyOn(globalThis, 'fetch');
    const { file } = await store.linkFile({
      filename: 'a.png',
      mimeType: 'image/png',
      sourceUrl: 'https://example.com/a.png',
    });
    const external = await read(file.id, link);
    expect(external.payload).toMatchObject({
      content_available: false,
      source_url: 'https://example.com/a.png',
    });
    expect(external.payload).not.toHaveProperty('download_url');
    expect(external).not.toHaveProperty('images');
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
    expect(link).not.toHaveBeenCalled();
  });

  it.each(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])(
    'returns %s as an image block, outside the JSON',
    async (mimeType) => {
      const { add, read, link } = setup();
      const file = await add(mimeType);
      const result = await read(file.id, link);
      const data = Buffer.from(PIXELS).toString('base64');
      expect(result.payload).toMatchObject({
        action: 'file_content',
        file: { id: file.id, mime_type: mimeType, size_bytes: PIXELS.length },
        content_available: true,
      });
      const content = memoryToolContent(result);
      expect(content).toEqual([
        { type: 'text', text: JSON.stringify(result.payload, null, 2) },
        { type: 'image', data, mimeType },
      ]);
      expect((content[0] as { text: string }).text).not.toContain(data);
      expect(link).not.toHaveBeenCalled();
    },
  );

  it('links to an image over the limit', async () => {
    const { add, read, link } = setup();
    const max = WORKSPACE_FILE_LIMITS.inlineImageBytesMax;
    const fits = await read((await add('image/png', new Uint8Array(max).fill(255))).id, link);
    expect(fits.images).toHaveLength(1);
    const over = await add('image/png', new Uint8Array(max + 1).fill(255));
    const result = await read(over.id, link);
    expect(result).not.toHaveProperty('images');
    expect(result.payload).toMatchObject({
      content_available: false,
      download_url: `https://files.example.com/${over.id}?token=t`,
    });
  });

  it.each(['video/mp4', 'audio/mpeg', 'application/pdf', 'application/zip'])(
    'gives a link to %s, or says there is none',
    async (mimeType) => {
      const { add, read, link } = setup();
      const file = await add(mimeType);
      const linked = await read(file.id, link);
      expect(link).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: file.id }));
      expect(linked.payload).toMatchObject({
        file: { id: file.id },
        content_available: false,
        download_url: `https://files.example.com/${file.id}?token=t`,
        expires_at: expiresAt.toISOString(),
        single_file: true,
      });
      expect(memoryToolContent(linked)).toHaveLength(1);
      for (const none of [undefined, () => null, async () => null]) {
        const { payload } = await read(file.id, none);
        expect(payload).toMatchObject({ content_available: false });
        expect(payload.message).toContain(mimeType);
        expect(payload).not.toHaveProperty('download_url');
      }
    },
  );

  it('gives no image and no link for an archived File', async () => {
    const { store, add, read, link } = setup();
    const content = vi.spyOn(store, 'getFileContent');
    for (const mimeType of ['image/png', 'video/mp4']) {
      const file = await add(mimeType, Uint8Array.from([...PIXELS, ...Buffer.from(mimeType)]));
      await store.archiveFile({ fileId: file.id, reason: 'Old' });
      const result = await read(file.id, link);
      expect(result).not.toHaveProperty('images');
      expect(result.payload).toMatchObject({ content_available: false, file: { archived: true } });
      expect(result.payload.message).toContain('archived');
      expect(result.payload).not.toHaveProperty('download_url');
    }
    expect(link).not.toHaveBeenCalled();
    expect(content).not.toHaveBeenCalled();
    // Text of an archived File can still be read.
    const text = await add('text/plain', 'old');
    await store.archiveFile({ fileId: text.id, reason: 'Old' });
    expect((await read(text.id)).payload.text).toBe('old');
  });
});

describe('getFileLocalPath', () => {
  it('is the checked path of the bytes, inside the store', async () => {
    const dir = tempDir();
    const blobs = new LocalBlobStore({ dir });
    const { store, add, read } = setup({ blobs });
    const file = await add('video/mp4');
    const path = (await store.getFileLocalPath(file.id))!;
    expect(path).toBe(join(dir, file.workspaceId, file.sha256!.slice(0, 2), file.sha256!));
    expect(Uint8Array.from(await readFile(path))).toEqual(PIXELS);
    const { payload } = await read(file.id, () => ({ kind: 'local', path }));
    expect(payload).toMatchObject({ content_available: false, local_path: path });
    expect(fileURLToPath(payload.file_uri as string)).toBe(path);

    const ref = { workspaceId: file.workspaceId, sha256: file.sha256! };
    await blobs.delete(ref);
    expect(await blobs.localPath(ref)).toBeNull();
    await expectMemoryError(store.getFileLocalPath(file.id), 'file_content_unavailable');
    const { file: linked } = await store.linkFile({ filename: 'x', hostLocation: '/etc/passwd' });
    await expectMemoryError(store.getFileLocalPath(linked.id), 'file_external');
  });

  it('is null when the bytes are not local files', async () => {
    const { store, add } = setup();
    expect(await store.getFileLocalPath((await add('video/mp4')).id)).toBeNull();
  });
});
