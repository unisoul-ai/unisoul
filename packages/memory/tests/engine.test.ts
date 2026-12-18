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
