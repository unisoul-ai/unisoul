import { join } from 'node:path';
import { describe, it } from 'vitest';
import { runMemoryBackendConformance } from '../src/conformance.js';
import { InMemoryBackend, SqliteBackend } from '../src/index.js';
import { AsyncTestBackend } from './async-backend.js';
import { tempDir } from './helpers.js';

runMemoryBackendConformance({ name: 'in-memory', describe, it, make: () => new InMemoryBackend() });
runMemoryBackendConformance({
  name: 'sqlite :memory:',
  describe,
  it,
  make: () => new SqliteBackend(':memory:'),
});
runMemoryBackendConformance({
  name: 'sqlite file',
  describe,
  it,
  make: () => new SqliteBackend(join(tempDir(), 'memory.db')),
});
runMemoryBackendConformance({
  name: 'async (in-memory)',
  describe,
  it,
  make: () => new AsyncTestBackend(new InMemoryBackend()),
});
