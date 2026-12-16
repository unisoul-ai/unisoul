import { describe, expect, it } from 'vitest';
import {
  MEMORY_TASK_STATUSES,
  MemoryError,
  applyUpdatePatch,
  isValidMemoryDate,
  normalizeActor,
  normalizeReason,
  normalizeTags,
  normalizeTaskTextFilter,
  normalizeUpdatedSince,
  validateCreate,
  type MemoryCreateChange,
} from '../src/index.js';

function create(partial: Partial<MemoryCreateChange>): MemoryCreateChange {
  return { kind: 'create', type: 'note', title: 'A note', ...partial };
}

function errorOf(run: () => unknown): MemoryError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(MemoryError);
    return error as MemoryError;
  }
  throw new Error('expected a MemoryError');
}

describe('memory validate: per-type status and fields', () => {
  it('applies defaults for every type', () => {
    expect(validateCreate(create({ type: 'project' }))).toMatchObject({
      status: 'planned',
      fields: {},
    });
    expect(validateCreate(create({ type: 'task' }))).toMatchObject({
      status: 'not_started',
      fields: {},
    });
    expect(validateCreate(create({ type: 'note' }))).toMatchObject({
      status: 'active',
      fields: {},
    });
    expect(validateCreate(create({ type: 'decision' }))).toMatchObject({
      status: 'proposed',
      fields: {},
    });
  });

  it('accepts the six task statuses except archived, which archive owns', () => {
    expect(MEMORY_TASK_STATUSES).toHaveLength(6);
    for (const status of MEMORY_TASK_STATUSES.filter((value) => value !== 'archived')) {
      expect(validateCreate(create({ type: 'task', status })).status).toBe(status);
    }
    expect(errorOf(() => validateCreate(create({ type: 'task', status: 'archived' }))).code).toBe(
      'validation_failed',
    );
  });

  it('rejects a status from another type and names the field', () => {
    const error = errorOf(() => validateCreate(create({ type: 'project', status: 'in_progress' })));
    expect(error.code).toBe('validation_failed');
    expect(error.message).toContain('status');
    expect(error.details.field).toBe('status');
    expect(errorOf(() => validateCreate(create({ type: 'note', status: 'done' }))).code).toBe(
      'validation_failed',
    );
    expect(validateCreate(create({ type: 'decision', status: 'superseded' })).status).toBe(
      'superseded',
    );
  });

  it('validates task fields', () => {
    const content = validateCreate(
      create({
        type: 'task',
        fields: {
          priority: 'urgent',
          area: ' Web ',
          assignee: 'Claude',
          due: '2026-12-31',
          order: 2.5,
        },
      }),
    );
    expect(content.fields).toEqual({
      priority: 'urgent',
      area: 'Web',
      assignee: 'Claude',
      due: '2026-12-31',
      order: 2.5,
    });
    expect(
      errorOf(() => validateCreate(create({ type: 'task', fields: { priority: 'p1' } }))).details
        .field,
    ).toBe('fields.priority');
    expect(
      errorOf(() => validateCreate(create({ type: 'task', fields: { due: '2026-02-30' } }))).details
        .field,
    ).toBe('fields.due');
    expect(
      errorOf(() =>
        validateCreate(create({ type: 'task', fields: { order: Number.POSITIVE_INFINITY } })),
      ).details.field,
    ).toBe('fields.order');
    expect(
      errorOf(() => validateCreate(create({ type: 'task', fields: { area: 'x'.repeat(81) } })))
        .details.field,
    ).toBe('fields.area');
  });

  it('validates decision fields and rejects unknown keys on every type', () => {
    expect(
      validateCreate(create({ type: 'decision', fields: { decided_on: '2026-12-10' } })).fields,
    ).toEqual({ decided_on: '2026-12-10' });
    for (const type of ['project', 'note', 'task', 'decision'] as const) {
      const error = errorOf(() => validateCreate(create({ type, fields: { colour: 'red' } })));
      expect(error.code).toBe('validation_failed');
      expect(error.details.field).toBe('fields.colour');
    }
    expect(
      errorOf(() => validateCreate(create({ type: 'note', fields: { priority: 'high' } }))).code,
    ).toBe('validation_failed');
  });

  it('rejects an unknown type', () => {
    expect(
      errorOf(() => validateCreate(create({ type: 'epic' as unknown as 'task' }))).details.field,
    ).toBe('type');
  });
});

describe('memory validate: text, tags and caps', () => {
  it('trims the title and caps it at 200', () => {
    expect(validateCreate(create({ title: '  Plan  ' })).title).toBe('Plan');
    expect(errorOf(() => validateCreate(create({ title: '   ' }))).details.field).toBe('title');
    expect(errorOf(() => validateCreate(create({ title: 'x'.repeat(201) }))).details.field).toBe(
      'title',
    );
  });

  it('caps the body at 100,000 characters', () => {
    expect(validateCreate(create({ body: 'x'.repeat(100_000) })).body).toHaveLength(100_000);
    expect(errorOf(() => validateCreate(create({ body: 'x'.repeat(100_001) }))).details.field).toBe(
      'body',
    );
  });

  it('normalises tags: lowercase, trimmed, de-duplicated, at most 20 of 1 to 40 chars', () => {
    expect(normalizeTags([' SEO ', 'seo', 'Launch'])).toEqual(['seo', 'launch']);
    expect(errorOf(() => normalizeTags([''])).details.field).toBe('tags');
    expect(errorOf(() => normalizeTags(['x'.repeat(41)])).details.field).toBe('tags');
    expect(normalizeTags(Array.from({ length: 25 }, () => 'same'))).toEqual(['same']);
    expect(
      errorOf(() => normalizeTags(Array.from({ length: 21 }, (_, index) => `t${index}`))).details
        .field,
    ).toBe('tags');
  });

  it('checks dates are real calendar days', () => {
    expect(isValidMemoryDate('2028-02-29')).toBe(true);
    expect(isValidMemoryDate('2026-02-29')).toBe(false);
    expect(isValidMemoryDate('2026-1-01')).toBe(false);
  });

  it('requires a reason of 1 to 500 characters when asked', () => {
    expect(normalizeReason(undefined, false)).toBeNull();
    expect(errorOf(() => normalizeReason('  ', true)).details.field).toBe('reason');
    expect(errorOf(() => normalizeReason('x'.repeat(501), true)).details.field).toBe('reason');
    expect(normalizeReason(' because ', true)).toBe('because');
  });

  it('requires an actor name and caps the client label', () => {
    expect(errorOf(() => normalizeActor({ name: ' ' })).details.field).toBe('actor.name');
    expect(
      errorOf(() => normalizeActor({ name: 'Claude', client: 'x'.repeat(81) })).details.field,
    ).toBe('actor.client');
    expect(normalizeActor({ name: ' Claude ', client: 'Claude Code' })).toEqual({
      agentConnectionId: null,
      name: 'Claude',
      client: 'Claude Code',
      userId: null,
    });
    expect(
      errorOf(() => normalizeActor({ name: 'Claude', userId: 'not-a-uuid' })).details.field,
    ).toBe('actor.userId');
  });
});

describe('memory validate: update patches', () => {
  const task = validateCreate(
    create({ type: 'task', fields: { priority: 'high', area: 'Web', due: '2026-12-31' } }),
  );

  it('merges fields and clears optional ones with null', () => {
    const next = applyUpdatePatch(task, { fields: { area: null, assignee: 'Cursor' } });
    expect(next.fields).toEqual({ priority: 'high', due: '2026-12-31', assignee: 'Cursor' });
    // null clears the priority: the task then has none.
    expect(applyUpdatePatch(task, { fields: { priority: null } }).fields).not.toHaveProperty(
      'priority',
    );
  });

  it('rejects unknown patch keys, a type change and an empty patch', () => {
    expect(
      errorOf(() => applyUpdatePatch(task, { type: 'note' } as unknown as { title: string }))
        .details.field,
    ).toBe('patch.type');
    expect(errorOf(() => applyUpdatePatch(task, {})).details.field).toBe('patch');
  });
});

describe('memory validate: secret gate', () => {
  // Obviously fake values shaped like what the scan flags. Never real secrets.
  const fakeToken = `ghp_${'X'.repeat(24)}`;

  it('blocks a secret in the title, body or tags with secret_detected', () => {
    expect(errorOf(() => validateCreate(create({ body: `use ${fakeToken} to deploy` }))).code).toBe(
      'secret_detected',
    );
    expect(
      errorOf(() => validateCreate(create({ title: 'password: hunter2-fake' }))).details.field,
    ).toBe('title');
    expect(
      errorOf(() => validateCreate(create({ tags: [`sk-${'a'.repeat(12)}`] }))).details.field,
    ).toBe('tags');
  });

  it('allows normal project notes: business figures, internal URLs, emails', () => {
    const content = validateCreate(
      create({
        body: 'Customer Acme hit 12,000 clicks/month and $5,000 MRR. Staging is http://localhost:3000. Ask ops@example.com.',
      }),
    );
    expect(content.body).toContain('Acme');
  });
});

describe('memory validate: search filters', () => {
  it('reads updated_since as a UTC date or an ISO 8601 datetime with Z or an offset', () => {
    expect(normalizeUpdatedSince('2026-12-11')).toBe('2026-12-11T00:00:00Z');
    expect(normalizeUpdatedSince(' 2028-02-29 ')).toBe('2028-02-29T00:00:00Z');
    for (const ok of [
      '2026-12-11T09:30Z',
      '2026-12-11T09:30:00Z',
      '2026-12-11T09:30:00.123456Z',
      '2026-12-11T09:30:00+10:00',
      '2026-12-11T23:59:59-05:30',
    ]) {
      expect(normalizeUpdatedSince(ok)).toBe(ok);
    }
  });

  it.each([
    '2026-02-30',
    '2026-02-29',
    '2026-13-01',
    '2026-12-11T24:00:00Z',
    '2026-12-11T10:60:00Z',
    '2026-12-11T10:00:61Z',
    '2026-12-11T10:00:00',
    '2026-12-11 10:00:00Z',
    '2026-12-11T10:00:00+15:00',
    '2026-02-30T10:00:00Z',
    'last week',
    '',
    '1733900000',
  ])('rejects updated_since %s with the accepted forms', (value) => {
    let caught: unknown;
    try {
      normalizeUpdatedSince(value);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MemoryError);
    expect((caught as MemoryError).code).toBe('validation_failed');
    expect((caught as MemoryError).details).toEqual({ field: 'updated_since' });
    expect((caught as MemoryError).message).toContain('YYYY-MM-DD');
  });

  it('rejects a non-string updated_since', () => {
    expect(() => normalizeUpdatedSince(20261211)).toThrow(MemoryError);
  });

  it('trims task text filters and rejects blank or long values', () => {
    expect(normalizeTaskTextFilter('  Cody ', 'assignee', 80)).toBe('Cody');
    for (const bad of ['', '   ', 'x'.repeat(81), 3]) {
      expect(() => normalizeTaskTextFilter(bad, 'assignee', 80)).toThrow(MemoryError);
    }
  });
});
