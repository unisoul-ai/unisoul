// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SPRINT_VIEW_V1_FIXTURE_AS_OF, SPRINT_VIEW_V1_FIXTURES } from '../src/fixtures.js';
import { isSprintView, SPRINT_VIEW_V1_SCHEMA, type SprintView } from '../src/index.js';
import { SprintBoard } from '../src/react.js';
import { expectNoAxeViolations } from './axe.js';
import { validateJsonSchema } from './json-schema.js';

afterEach(cleanup);

const fixtures: Array<[string, SprintView]> = Object.entries(SPRINT_VIEW_V1_FIXTURES);

describe('SprintView v1 fixtures', () => {
  it.each(fixtures)('%s fits the contract and survives JSON', (_name, view) => {
    expect(view.schemaVersion).toBe(1);
    expect(view.asOf).toBe(SPRINT_VIEW_V1_FIXTURE_AS_OF);
    expect(isSprintView(view)).toBe(true);
    expect(validateJsonSchema(SPRINT_VIEW_V1_SCHEMA, view)).toEqual([]);
    expect(JSON.parse(JSON.stringify(view))).toEqual(view);
  });

  it.each(fixtures)('%s renders with no axe violations', async (_name, view) => {
    const { container } = render(
      <main>
        <SprintBoard view={view} now={Date.parse(view.asOf)} headingLevel={1} />
      </main>,
    );
    await expectNoAxeViolations(container);
  });

  it('cover every empty reason, a full board and a truncated one', () => {
    const { full, truncated, ...empty } = SPRINT_VIEW_V1_FIXTURES;
    expect(full.emptyReason).toBeNull();
    expect(full.columns.every((column) => column.tasks.length === column.count)).toBe(true);
    expect(truncated.truncated).toBe(true);
    expect(truncated.project).not.toBeNull();
    expect(
      Object.values(empty)
        .map((view) => view.emptyReason)
        .sort(),
    ).toEqual(['no_active_sprint', 'not_found', 'sprint_empty']);
  });
});
