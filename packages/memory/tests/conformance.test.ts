import { join } from 'node:path';
import { describe, it } from 'vitest';
import { runBlobStoreConformance, runMemoryBackendConformance } from '../src/conformance.js';
import { InMemoryBackend, LocalBlobStore, MemoryBlobStore, SqliteBackend } from '../src/index.js';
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

runBlobStoreConformance({ name: 'memory', describe, it, make: () => new MemoryBlobStore() });
runBlobStoreConformance({
  name: 'local folder',
  describe,
  it,
  make: () => new LocalBlobStore({ dir: join(tempDir(), 'files') }),
});
