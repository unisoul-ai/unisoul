import { describe, expect, it } from 'vitest';
import { categoryFromLabel } from '../src/index.js';

describe('categoryFromLabel engineering aliases', () => {
  it('maps dev-tools, devtools and robotics labels onto engineering', () => {
    for (const label of ['dev-tools', 'devtools', 'Dev Tools', 'robotics', 'Robotics']) {
      expect(categoryFromLabel(label)?.slug, label).toBe('engineering');
    }
  });
});
