import axe from 'axe-core';
import { expect } from 'vitest';

/**
 * Run axe on an element and fail on any violation. Colour contrast is left
 * out: jsdom does no layout or painting, so axe cannot measure it here.
 */
export async function expectNoAxeViolations(element: Element): Promise<void> {
  const results = await axe.run(element, {
    rules: { 'color-contrast': { enabled: false } },
  });
  expect(results.violations.map(({ id, help }) => `${id}: ${help}`)).toEqual([]);
}
