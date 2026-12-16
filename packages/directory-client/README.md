# @unisoul-ai/directory-client

Read-only client for the Unisoul public directory API (`/public/v1`). No runtime package dependencies.

## Install

```sh
npm install @unisoul-ai/directory-client
```

Node.js 22.14 or later. ESM only. Licensed under Apache-2.0.

The hosted directory is at `DEFAULT_DIRECTORY_URL` (`https://api.unisoul.ai`). `baseUrl` is still required, so name it explicitly. Use the bundled contract fixtures to work offline.

```ts
import {
  createDirectoryClient,
  createFixtureFetch,
  DEFAULT_DIRECTORY_URL,
  FIXTURE_BASE_URL,
} from '@unisoul-ai/directory-client';

const live = createDirectoryClient({ baseUrl: DEFAULT_DIRECTORY_URL });
const client = createDirectoryClient({ baseUrl: FIXTURE_BASE_URL, fetch: createFixtureFetch() });

const personas = await client.listPersonas({ skill: 'release-notes-writer' });
const persona = await client.getPersona('launch-desk'); // or { revision: 2 }
const soulMd = await client.getPersonaSoulMd('launch-desk');
const skill = await client.getSkill('release-notes-writer');
const bundle = await client.downloadSkillBundle('release-notes-writer', skill.revision);
```

For a live directory, pass its origin as `baseUrl` (without `/public/v1`).

## Trust

- Every JSON response is checked for the fields the contract requires. Drift raises `DirectoryIntegrityError`.
- `downloadSkillBundle` checks slug, revision, `X-Manifest-Sha256`, duplicate paths and each file's SHA-256 before returning.
- `DirectoryRevokedError` (410) carries the revocation and any replacement revision. Do not install a revoked version.
- `DirectorySourceFetchError` (403) carries the publisher repository, commit and path for skills the directory may not redistribute.
- `DirectoryRateLimitError` (429) carries `retryAfterSeconds`.

## Fixtures

`fixtures/public-v1/` holds one response per read operation, plus revoked and source-fetch cases. `tests/contract.test.ts` checks every fixture against `docs/api/public-directory.openapi.yaml`. The fixtures use a fictional persona and skills. They are excluded from Prettier so their hashes stay exact.
