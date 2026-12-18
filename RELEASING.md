# Releasing

All `@unisoul-ai` packages share one version and are published together. Internal dependencies use `workspace:*`, which pnpm replaces with the exact version when it publishes.

## Prepare the release PR

1. Set the version in every package:

   ```sh
   pnpm -r --filter './packages/*' exec npm pkg set version=<version>
   ```

2. Set `CLI_VERSION` in `packages/cli/src/cli.ts`, its expectation in `packages/cli/tests/cli.test.ts`, and `SERVER_VERSION` in `packages/mcp-local/src/server.ts`. Tests fail if either constant differs from its `package.json`.
3. Move each package's `## Unreleased` changelog section under the new version heading. Give packages with no changes a one-line entry.
4. Check that nothing still points at the old version:

   ```sh
   git grep -n "<old version>" -- ':!**/CHANGELOG.md' ':!pnpm-lock.yaml'
   ```

5. Run the checks and a publish dry run:

   ```sh
   pnpm install --frozen-lockfile
   pnpm build && pnpm typecheck && pnpm lint && pnpm test
   pnpm exec prettier --check .
   pnpm -r publish --dry-run --access public --no-git-checks
   ```

6. Merge the PR once CI is green.

## Publish

Publish from GitHub Actions. The Publish workflow (`.github/workflows/publish.yml`) runs on a `v*` tag. It builds, tests and runs `pnpm -r publish --access public`, which publishes every package whose version is not on npm yet, in dependency order, with provenance.

```sh
git checkout main && git pull
git tag v<version>
git push origin v<version>
```

If npm asks a maintainer to approve the publish with two-factor authentication, approve it on npmjs.com.

The workflow can also be started by hand. Pick the `v<version>` tag as the ref, not a branch: a manual run publishes whatever that ref contains.

**A package name that is new on npm** (for 0.2.0: `memory`, `handoff` and `handoff-protocol`) is created by its first publish. Before tagging, check that the `NPM_TOKEN` secret is still valid and can publish new packages in the `@unisoul-ai` scope, not only the existing ones. Otherwise the run stops at the first new name.

**Publishing from a maintainer's machine** is a fallback only: the packages get no provenance statement. npm asks for a one-time password.

```sh
git checkout v<version>
pnpm install --frozen-lockfile
pnpm build && pnpm typecheck && pnpm lint && pnpm test
pnpm -r publish --access public
```

## Check it

```sh
npm view @unisoul-ai/cli version
npx -y @unisoul-ai/cli@<version> --version
```

## If something goes wrong

- **The run stopped partway.** Fix the cause, then re-run the failed Publish run (or start Publish by hand on the `v<version>` tag). pnpm skips the packages already on npm at that version.
- **A published version is broken.** npm does not allow republishing a version. Release a new patch version, and mark the bad one with `npm deprecate @unisoul-ai/<package>@<version> "<reason>"`.
