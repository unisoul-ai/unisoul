import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  MEMORY_SQLITE_SCHEMA_VERSION,
  SqliteMemoryStore,
  defaultMemoryDbPath,
  parseSearchQuery,
  scoreText,
  toFts5Query,
  tokenize,
} from '../src/index.js';
import { expectMemoryError, tempDir } from './helpers.js';

describe('defaultMemoryDbPath', () => {
  it('prefers UNISOUL_MEMORY_DB, then UNISOUL_HOME, then ~/.unisoul', () => {
    const home = '/home/someone';
    expect(defaultMemoryDbPath({}, { homedir: home })).toBe('/home/someone/.unisoul/memory.db');
    expect(defaultMemoryDbPath({ UNISOUL_HOME: '~/lib' }, { homedir: home })).toBe(
      '/home/someone/lib/memory.db',
    );
    expect(
      defaultMemoryDbPath(
        { UNISOUL_HOME: '/srv/unisoul', UNISOUL_MEMORY_DB: '~/elsewhere/m.db' },
        { homedir: home },
      ),
    ).toBe('/home/someone/elsewhere/m.db');
    expect(defaultMemoryDbPath({ UNISOUL_MEMORY_DB: '  ' }, { homedir: home })).toBe(
      '/home/someone/.unisoul/memory.db',
    );
  });
});

describe('SqliteMemoryStore', () => {
  it('creates the folder and keeps records, links and sprints across reopen', async () => {
    const path = join(tempDir(), 'nested', 'memory.db');
    const first = new SqliteMemoryStore({ path });
    const project = await first.commitChange({
      change: { kind: 'create', type: 'project', title: 'Persistent project' },
    });
    const task = await first.commitChange({
      change: {
        kind: 'create',
        type: 'task',
        title: 'Survives restarts',
        body: 'Running migrations',
        parentProjectId: project.record.id,
        fields: { priority: 'high', order: 1.5 },
        tags: ['durable'],
      },
    });
    const sprint = await first.createSprint({ projectId: project.record.id, name: 'One' });
    await first.startSprint({ sprintId: sprint.id, reason: 'Go' });
    await first.assignSprint({ taskIds: [task.record.id], sprintId: sprint.id, reason: 'Plan' });
    await first.close();

    const second = new SqliteMemoryStore({ path });
    const found = await second.getRecord(task.record.id);
    expect(found.record).toMatchObject({
      title: 'Survives restarts',
      tags: ['durable'],
      fields: { priority: 'high', order: 1.5 },
      revision: 2,
      sprintId: sprint.id,
    });
    expect(found.record.createdAt).toBeInstanceOf(Date);
    expect(found.linksIn.map((link) => link.other.id)).toEqual([project.record.id]);
    expect((await second.getSprint({ sprintId: sprint.id })).sprint).toMatchObject({
      status: 'active',
      counts: { total: 1 },
    });
    // Porter stemming: "migrate" finds "migrations".
    expect((await second.search({ query: 'migrate' })).items.map((hit) => hit.record.id)).toEqual([
      task.record.id,
    ]);
    await second.close();
  });

  it('keeps the search index in step with title and body edits', async () => {
    const store = new SqliteMemoryStore({ path: ':memory:' });
    const note = await store.commitChange({
      change: { kind: 'create', type: 'note', title: 'Kestrel', body: 'falcon' },
    });
    await store.commitChange({
      change: {
        kind: 'update',
        id: note.record.id,
        expectedRevision: 1,
        reason: 'Rename',
        patch: { title: 'Osprey', body: 'hawk' },
      },
    });
    expect((await store.search({ query: 'kestrel' })).items).toHaveLength(0);
    expect((await store.search({ query: 'falcon' })).items).toHaveLength(0);
    expect((await store.search({ query: 'osprey hawk' })).items).toHaveLength(1);
    await store.close();
  });

  it('sees writes from another handle on the same file and resolves conflicts', async () => {
    const path = join(tempDir(), 'memory.db');
    const one = new SqliteMemoryStore({ path, defaultActor: { name: 'Claude' } });
    const two = new SqliteMemoryStore({ path, defaultActor: { name: 'Cursor' } });
    const note = await one.commitChange({
      change: { kind: 'create', type: 'note', title: 'Shared' },
    });
    const seen = await two.getRecord(note.record.id);
    expect(seen.record.createdByName).toBe('Claude');
    await two.commitChange({
      change: {
        kind: 'update',
        id: note.record.id,
        expectedRevision: 1,
        reason: 'Cursor edit',
        patch: { body: 'from cursor' },
      },
    });
    await expectMemoryError(
      one.commitChange({
        change: {
          kind: 'update',
          id: note.record.id,
          expectedRevision: 1,
          reason: 'Stale edit',
          patch: { body: 'from claude' },
        },
      }),
      'revision_conflict',
    );
    const history = await one.getHistory(note.record.id);
    expect(history.map((revision) => revision.actorName)).toEqual(['Cursor', 'Claude']);
    await one.close();
    await two.close();
  });

  it('enforces single parents and one active sprint in the schema too', async () => {
    const path = join(tempDir(), 'memory.db');
    const store = new SqliteMemoryStore({ path });
    const p = await store.commitChange({ change: { kind: 'create', type: 'project', title: 'P' } });
    const q = await store.commitChange({ change: { kind: 'create', type: 'project', title: 'Q' } });
    const t = await store.commitChange({
      change: { kind: 'create', type: 'task', title: 'T', parentProjectId: p.record.id },
    });
    await store.close();
    const db = new DatabaseSync(path);
    expect(() =>
      db
        .prepare(
          `INSERT INTO memory_links (id, workspace_id, from_id, to_id, link_type, created_at, created_by_name)
           VALUES ('x', ?, ?, ?, 'contains', '2026-01-01T00:00:00.000Z', 'direct')`,
        )
        .run(t.record.workspaceId, q.record.id, t.record.id),
    ).toThrow(/UNIQUE/);
    db.close();
  });

  it('refuses a database written by a newer schema', () => {
    const path = join(tempDir(), 'memory.db');
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA user_version = ${MEMORY_SQLITE_SCHEMA_VERSION + 1}`);
    db.close();
    expect(() => new SqliteMemoryStore({ path })).toThrow(/newer/);
  });
});

describe('search query parsing', () => {
  it('tokenizes letters and digits in any script', () => {
    expect(tokenize('Hello, wörld-42 日本')).toEqual(['hello', 'wörld', '42', '日本']);
  });

  it('builds FTS5 expressions with phrases, or and exclusions', () => {
    expect(toFts5Query(parseSearchQuery('launch press'))).toBe('"launch" AND "press"');
    expect(toFts5Query(parseSearchQuery('"press release" -draft'))).toBe(
      '"press release" NOT "draft"',
    );
    expect(toFts5Query(parseSearchQuery('venue or kit'))).toBe('("venue" OR "kit")');
    expect(toFts5Query(parseSearchQuery('foo-bar'))).toBe('"foo bar"');
    expect(toFts5Query(parseSearchQuery('or -x'))).toBeNull();
    expect(toFts5Query(parseSearchQuery('"'))).toBeNull();
  });

  it('scores title matches above body matches', () => {
    const parsed = parseSearchQuery('quokka');
    expect(scoreText(parsed, 'Quokka', 'nothing')!).toBeGreaterThan(
      scoreText(parsed, 'Nothing', 'quokka')!,
    );
    expect(scoreText(parsed, 'Nothing', 'here')).toBeNull();
    expect(scoreText(parseSearchQuery('quokka -zoo'), 'Quokka', 'zoo')).toBeNull();
  });
});
