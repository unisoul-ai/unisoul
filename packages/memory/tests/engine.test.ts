import { describe, expect, it } from 'vitest';
import { InMemoryBackend, MemoryEngine, SqliteBackend, normalizeActor } from '../src/index.js';
import { WS_A } from './helpers.js';

const actor = normalizeActor({ name: 'Claude' });

describe('MemoryEngine used directly', () => {
  for (const [name, make] of [
    ['in-memory', () => new InMemoryBackend()],
    ['sqlite', () => new SqliteBackend(':memory:')],
  ] as const) {
    it(`keeps overlapping writes apart on a serial backend (${name})`, async () => {
      const engine = new MemoryEngine(make());
      const failing = engine.commitChange(WS_A, actor, {
        change: { kind: 'create', type: 'note', title: '' },
      });
      const passing = engine.commitChange(WS_A, actor, {
        change: { kind: 'create', type: 'note', title: 'Kept' },
      });
      await expect(failing).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(passing).resolves.toMatchObject({ revision: 1 });
      const found = await engine.search(WS_A, {});
      expect(found.items.map((item) => item.record.title)).toEqual(['Kept']);
    });
  }

  it('pages a text search with more matches than one id list holds', async () => {
    const engine = new MemoryEngine(new SqliteBackend(':memory:'));
    for (let batch = 0; batch < 7; batch += 1) {
      await engine.commitBatch(WS_A, actor, {
        operations: Array.from({ length: 100 }, (_, index) => ({
          action: 'create' as const,
          change: {
            kind: 'create' as const,
            type: 'note' as const,
            title: `Common note ${batch * 100 + index}`,
          },
        })),
      });
    }
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await engine.search(WS_A, { query: 'common', limit: 100, cursor });
      for (const item of page.items) seen.add(item.record.id);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen.size).toBe(700);
  });

  it('settles once every started operation has', async () => {
    const engine = new MemoryEngine(new InMemoryBackend());
    let done = false;
    void engine
      .commitChange(WS_A, actor, { change: { kind: 'create', type: 'note', title: 'One' } })
      .then(() => {
        done = true;
      });
    await engine.settled();
    expect(done).toBe(true);
  });
});
