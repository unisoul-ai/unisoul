import { describe, expect, it } from 'vitest';
import {
  FILE_READ_ACTION_ARGS,
  FILE_WRITE_ACTION_ARGS,
  FILE_WRITE_REQUIRED_ARGS,
  InMemoryMemoryStore,
  callMemoryTool,
  memoryToolDefinitions,
  memoryToolNames,
  type MemoryToolKind,
} from '../src/index.js';

type Payload = Record<string, unknown>;

function setup() {
  const store = new InMemoryMemoryStore();
  const call = (kind: MemoryToolKind, args: Record<string, unknown>) =>
    callMemoryTool(store, kind, args, { files: true, actor: { name: 'Claude' } });
  const ok = async (kind: MemoryToolKind, args: Record<string, unknown>): Promise<Payload> => {
    const result = await call(kind, args);
    if (!result.ok) throw new Error(result.error.message);
    return result.payload as Payload;
  };
  const refused = async (kind: MemoryToolKind, args: Record<string, unknown>) => {
    const result = await call(kind, args);
    if (result.ok) throw new Error('expected a refusal');
    return result.error;
  };
  return { store, ok, refused };
}

const schemaOf = (index: number, files: boolean) =>
  memoryToolDefinitions({ files })[index]!.inputSchema as {
    properties: Record<string, { enum?: string[] }>;
  };

describe('File tool actions', () => {
  it('are offered only when asked for', async () => {
    const text = JSON.stringify(memoryToolDefinitions());
    expect(text).not.toMatch(/add_file|cite_file|file_content|content_base64/);
    const result = await callMemoryTool(new InMemoryMemoryStore(), 'read', { action: 'files' });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_params' } });

    for (const [index, table] of [FILE_READ_ACTION_ARGS, FILE_WRITE_ACTION_ARGS].entries()) {
      const { properties } = schemaOf(index, true);
      expect(properties.action!.enum).toEqual([
        ...schemaOf(index, false).properties.action!.enum!,
        ...Object.keys(table),
      ]);
      for (const args of Object.values(table)) {
        for (const arg of args) expect(properties).toHaveProperty(arg);
      }
    }
    expect(Object.keys(FILE_WRITE_REQUIRED_ARGS)).toEqual(Object.keys(FILE_WRITE_ACTION_ARGS));
    const [read, write] = memoryToolDefinitions({ prefix: 'x__', files: true });
    expect(read!.description).toContain('cite Files with x__memory_write');
    expect(write!.description).toContain('x__memory action=files');
  });

  it('add, read, cite and archive a File', async () => {
    const { ok } = setup();
    const added = await ok('write', {
      action: 'add_file',
      filename: 'data.csv',
      mime_type: 'text/csv',
      content: 'a,b\n1,2\n',
      title: 'Data',
      tags: ['q3'],
    });
    const file = added.file as { id: string };
    expect(added).toMatchObject({
      created: true,
      file: { filename: 'data.csv', size_bytes: 8, is_text: true, archived: false, tags: ['q3'] },
    });
    const again = await ok('write', {
      action: 'add_file',
      filename: 'other.csv',
      mime_type: 'text/csv',
      content_base64: Buffer.from('a,b\n1,2\n').toString('base64'),
    });
    expect(again).toMatchObject({ created: false, file: { id: file.id, filename: 'data.csv' } });
    expect(again).toHaveProperty('message');

    expect(await ok('read', { action: 'files', tag: 'q3' })).toMatchObject({
      items: [{ id: file.id }],
      next_cursor: null,
    });
    expect(await ok('read', { action: 'file', file_id: file.id })).toEqual({
      action: 'file',
      file,
    });
    const part = { action: 'file_content', file_id: file.id, max_chars: 4 };
    expect(await ok('read', part)).toMatchObject({ text: 'a,b\n', next_offset: 4, total_chars: 8 });
    expect(await ok('read', { ...part, offset: 4 })).toMatchObject({
      text: '1,2\n',
      next_offset: null,
    });

    await ok('write', { action: 'create', type: 'note', title: 'Findings' });
    const cited = await ok('write', {
      action: 'cite_file',
      id: 1,
      file_id: file.id,
      reason: 'row 2',
    });
    expect(cited).toMatchObject({
      created: true,
      citation: { origin: 'cited', reason: 'row 2' },
      record: { ref: '#1', title: 'Findings' },
    });
    const files = [{ citation: { file_id: file.id }, file: { id: file.id } }];
    expect(await ok('read', { action: 'record_files', id: '#1' })).toMatchObject({ files });
    expect(await ok('read', { action: 'get', id: '#1' })).toMatchObject({ files });
    expect(await ok('read', { action: 'file_citations', file_id: file.id })).toMatchObject({
      total: 1,
      citations: [{ reason: 'row 2', record: { ref: '#1' } }],
    });

    expect(
      await ok('write', { action: 'archive_file', file_id: file.id, reason: 'Old' }),
    ).toMatchObject({ file: { archived: true, archived_reason: 'Old' } });
    const lint = await ok('read', { action: 'lint' });
    expect(lint.findings).toContainEqual(
      expect.objectContaining({
        kind: 'broken_citation',
        file: { id: file.id, filename: 'data.csv', title: 'Data' },
      }),
    );
    const removed = await ok('write', {
      action: 'uncite_file',
      id: '#1',
      file_id: file.id,
      reason: 'Replaced',
    });
    expect(removed).toMatchObject({ citation: { removed_reason: 'Replaced' } });
    expect(removed).not.toHaveProperty('created');
    expect(await ok('write', { action: 'unarchive_file', file_id: file.id })).toMatchObject({
      file: { archived: false },
    });
  });

  it('explain what is wrong with a call', async () => {
    const { refused } = setup();
    const file = { action: 'add_file', filename: 'a.bin', mime_type: 'application/octet-stream' };
    expect(await refused('write', file)).toMatchObject({ details: { field: 'content' } });
    expect(await refused('write', { ...file, content: 'a', content_base64: 'YQ==' })).toMatchObject(
      { details: { field: 'content' } },
    );
    for (const bad of ['a', 'YQ', 'Y-_=', '====']) {
      expect(await refused('write', { ...file, content_base64: bad })).toMatchObject({
        code: 'validation_failed',
      });
    }
    const missing = await refused('write', { action: 'archive_file' });
    expect(missing.details).toMatchObject({ missing: ['file_id', 'reason'] });
    expect(await refused('read', { action: 'file' })).toMatchObject({
      details: { field: 'file_id' },
    });
    expect(await refused('read', { action: 'files', file_id: 'x' })).toMatchObject({
      code: 'unknown_field',
    });
    const batch = await refused('write', { action: 'batch', operations: [file] });
    expect(batch.message).toContain('action must be one of');
    expect(memoryToolNames().read).toBe('memory');
  });
});
