import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { MEMORY_SQLITE_SCHEMA_VERSION, SqliteMemoryStore } from '../src/index.js';
import { MEMORY_V3_SCHEMA } from './fixtures/memory-v3-schema.js';
import { tempDir } from './helpers.js';

const WS = '00000000-0000-0000-0000-000000000000';
const id = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-12-01T00:00:00.000Z';

/** A version 3 file with one of everything that points at a record. */
function versionThree(): string {
  const path = join(tempDir(), 'v3.db');
  const db = new DatabaseSync(path);
  db.exec(MEMORY_V3_SCHEMA);
  const record = db.prepare(
    `INSERT INTO memory_records (rowid, id, workspace_id, type, title, body, status, created_at,
       created_by_name, updated_at, updated_by_name, number, key, assignee_agent_connection_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Claude', ?, 'Claude', ?, ?, ?)`,
  );
  // Rowids with gaps: the search index refers to them.
  record.run(3, id(1), WS, 'project', 'Launch', '', 'active', AT, AT, 1, 'LCH', null);
  record.run(7, id(2), WS, 'task', 'Press kit', 'Kestrel', 'done', AT, AT, 2, null, 'bot');
  record.run(9, id(3), WS, 'note', 'Company', 'See [[Press kit]]', 'active', AT, AT, 3, null, null);
  const revision = db.prepare(
    `INSERT INTO memory_record_revisions (id, record_id, workspace_id, revision, change_kind,
       snapshot, content_sha256, actor_name, created_at)
     VALUES (?, ?, ?, 1, 'create', '{}', 'x', 'Claude', ?)`,
  );
  for (const n of [1, 2, 3]) revision.run(`r${n}`, id(n), WS, AT);
  const link = db.prepare(
    `INSERT INTO memory_links (id, workspace_id, from_id, to_id, link_type, reason, created_at,
       created_by_name, removed_at)
     VALUES (?, ?, ?, ?, ?, 'why', ?, 'Claude', ?)`,
  );
  link.run('l1', WS, id(1), id(2), 'contains', AT, null);
  link.run('l2', WS, id(1), id(3), 'related_to', AT, AT);
  db.prepare(
    `INSERT INTO memory_hubs (workspace_id, record_id, slug, added_at, added_by_name)
     VALUES (?, ?, 'company', ?, 'Claude')`,
  ).run(WS, id(3), AT);
  db.prepare('INSERT INTO memory_workspace_counters VALUES (?, 4)').run(WS);
  db.prepare(
    `INSERT INTO memory_project_sprints (id, workspace_id, project_id, name, slug, position,
       created_at, created_by_name, updated_at, updated_by_name)
     VALUES (?, ?, ?, 'Week 1', 'week-1', 0, ?, 'Claude', ?, 'Claude')`,
  ).run(id(9), WS, id(1), AT, AT);
  db.exec('PRAGMA user_version = 3');
  db.close();
  return path;
}

const TABLES = [
  'memory_records',
  'memory_record_revisions',
  'memory_links',
  'memory_hubs',
  'memory_project_sprints',
  'memory_workspace_counters',
];
const dump = (path: string) => {
  const db = new DatabaseSync(path);
  const rows = Object.fromEntries(
    TABLES.map((table) => [
      table,
      db.prepare(`SELECT rowid AS row_id, * FROM ${table} ORDER BY rowid`).all(),
    ]),
  );
  db.close();
  return rows;
};

describe('sqlite: version 3 databases upgrade in place', () => {
  it('keeps every row, then takes the new types and links', async () => {
    const path = versionThree();
    const before = dump(path);
    const store = new SqliteMemoryStore({ path });
    const upgraded = dump(path);
    expect(upgraded).toEqual({
      ...before,
      memory_records: before.memory_records!.map((row) => ({ ...row, aliases: '[]' })),
    });

    // The search index still finds the old text, and follows edits.
    expect((await store.search({ query: 'kestrel' })).items[0]!.record.ref).toBe('LCH-2');
    const page = await store.getRecord(id(3));
    expect(page.hub?.slug).toBe('company');
    // Links are only added when a body is saved again.
    expect(page.linksOut).toEqual([]);
    expect(page.record).not.toHaveProperty('aliases');
    // But lint reads the wikilink, so neither end counts as unlinked.
    expect((await store.lint({ staleDays: 3_650 })).total).toBe(0);
    await store.commitChange({
      change: {
        kind: 'update',
        id: id(3),
        expectedRevision: 1,
        reason: 'Tag',
        patch: { tags: ['x'], aliases: ['Us'] },
      },
    });
    expect((await store.getRecord('LCH-2')).linksIn.map((link) => link.linkType)).toEqual([
      'contains',
      'mentions',
    ]);
    await store.commitChange({ change: { kind: 'create', type: 'person', title: 'Ana' } });
    expect((await store.getRecord('#4')).record.type).toBe('person');
    await store.close();

    const db = new DatabaseSync(path);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: MEMORY_SQLITE_SCHEMA_VERSION,
    });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    db.exec("INSERT INTO memory_records_fts (memory_records_fts) VALUES ('integrity-check')");
    // Cascades still reach the rebuilt tables.
    db.exec('PRAGMA foreign_keys = ON');
    db.prepare('DELETE FROM memory_records WHERE id = ?').run(id(2));
    expect(db.prepare('SELECT count(*) AS n FROM memory_links').get()).toEqual({ n: 1 });
    db.close();

    const reopened = new SqliteMemoryStore({ path });
    expect((await reopened.getRecord('#3')).record.aliases).toEqual(['Us']);
    await reopened.close();
  });

  it('turns foreign keys back on after upgrading', async () => {
    const store = new SqliteMemoryStore({ path: versionThree() });
    const { db } = (store as unknown as { engine: { backend: { db: DatabaseSync } } }).engine
      .backend;
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
    await store.close();
  });

  it('leaves the file as it was when the upgrade fails', () => {
    const path = versionThree();
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE memory_links_v4 (x)');
    db.close();
    const before = dump(path);
    expect(() => new SqliteMemoryStore({ path })).toThrow(/already exists/);
    expect(dump(path)).toEqual(before);
  });
});
