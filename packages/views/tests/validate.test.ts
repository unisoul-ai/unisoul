import { describe, expect, it } from 'vitest';
import { isSprintView, toSprintView, type SprintView } from '../src/index.js';
import { AS_OF, fullView } from './fixtures.js';

const broken = (change: (view: Record<string, unknown>) => void): unknown => {
  const copy = structuredClone(fullView()) as unknown as Record<string, unknown>;
  change(copy);
  return copy;
};

describe('isSprintView', () => {
  it('accepts what the mapper makes', () => {
    expect(isSprintView(fullView())).toBe(true);
    expect(isSprintView(toSprintView(null, { asOf: AS_OF }))).toBe(true);
    expect(isSprintView(toSprintView(null, { asOf: AS_OF, missing: 'not_found' }))).toBe(true);
    expect(isSprintView(JSON.parse(JSON.stringify(fullView())))).toBe(true);
  });

  it('accepts fewer columns, and statuses a project defines', () => {
    const view = fullView();
    expect(isSprintView({ ...view, columns: view.columns.slice(0, 1) })).toBe(true);
    expect(
      isSprintView({
        ...view,
        columns: [
          {
            status: 'booked',
            label: 'Booked',
            category: 'done',
            tone: 'mint',
            count: 0,
            tasks: [],
          },
        ],
        totals: { all: 0, byStatus: { booked: 0 } },
      }),
    ).toBe(true);
  });

  it('ignores fields it does not know', () => {
    expect(isSprintView({ ...fullView(), extra: true })).toBe(true);
  });

  it.each([null, undefined, 'board', 42, [], {}])('rejects %j', (value) => {
    expect(isSprintView(value)).toBe(false);
  });

  it.each<[string, (view: Record<string, unknown>) => void]>([
    ['another schema version', (view) => (view.schemaVersion = 2)],
    ['no asOf', (view) => delete view.asOf],
    ['an asOf that is not a time', (view) => (view.asOf = 'yesterday')],
    ['a sprint with no name', (view) => delete (view.sprint as Record<string, unknown>).name],
    ['an unknown sprint label', (view) => ((view.sprint as Record<string, unknown>).label = 'x')],
    ['a project with no title', (view) => (view.project = { id: 'p', ref: null })],
    ['columns that are not a list', (view) => (view.columns = {})],
    ['no columns', (view) => (view.columns = [])],
    [
      '25 columns',
      (view) =>
        (view.columns = Array.from({ length: 25 }, (_, n) => ({
          status: `s${n}`,
          label: 'S',
          count: 0,
          tasks: [],
        }))),
    ],
    [
      'an unknown category',
      (view) => ((view.columns as SprintView['columns'])[0]!.category = 'x' as never),
    ],
    ['a tone that is not text', (view) => ((view.columns as { tone?: unknown }[])[0]!.tone = 1)],
    [
      'a repeated column',
      (view) => ((view.columns as unknown[])[1] = (view.columns as unknown[])[0]),
    ],
    [
      'a column status with no total',
      (view) => ((view.columns as SprintView['columns'])[0]!.status = 'x'),
    ],
    ['a negative count', (view) => ((view.columns as SprintView['columns'])[0]!.count = -1)],
    [
      'a task with no title',
      (view) =>
        delete (view.columns as never as [{ tasks: [Record<string, unknown>] }])[0].tasks[0].title,
    ],
    [
      'an unknown priority',
      (view) => ((view.columns as SprintView['columns'])[0]!.tasks[0]!.priority = 'x' as never),
    ],
    [
      'a url that is not text',
      (view) => ((view.columns as SprintView['columns'])[0]!.tasks[0]!.url = 5 as never),
    ],
    ['no totals', (view) => delete view.totals],
    [
      'totals missing a status',
      (view) => delete (view.totals as { byStatus: Record<string, unknown> }).byStatus.done,
    ],
    ['truncated that is not a boolean', (view) => (view.truncated = 'no')],
    ['a limit that is not a count', (view) => (view.limit = 1.5)],
    ['an unknown empty reason', (view) => (view.emptyReason = 'gone')],
  ])('rejects %s', (_name, change) => {
    expect(isSprintView(broken(change))).toBe(false);
  });
});
