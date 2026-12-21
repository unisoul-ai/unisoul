import { defineConfig, mergeConfig } from 'vitest/config';
import { nodeTestConfig } from '../../vitest.shared.js';

// Component tests are .tsx and ask for jsdom with a `@vitest-environment`
// comment; the rest run in node like every other package.
export default mergeConfig(
  nodeTestConfig,
  defineConfig({ test: { include: ['tests/**/*.test.tsx'] } }),
);
