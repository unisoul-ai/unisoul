# Releasing

All `@unisoul-ai` packages share one version and are published together. Internal dependencies use `workspace:*`, which pnpm replaces with the exact version when it publishes.

## Prepare the release PR

1. Set `"version"` to the new version in every `packages/*/package.json`.
2. Set `CLI_VERSION` in `packages/cli/src/cli.ts`, its expectation in `packages/cli/tests/cli.test.ts`, and `SERVER_VERSION` in `packages/mcp-local/src/server.ts`.
3. Move each package's `## Unreleased` changelog section under the new version heading. Give packages with no changes a one-line entry.
4. Check that nothing still points at the old version:

   ```sh
   grep -rn "<old version>" packages --include=*.ts --include=*.json --include=*.md | grep -v CHANGELOG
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

Publishing runs in GitHub Actions (`.github/workflows/publish.yml`) on a `v*` tag or a manual run. It builds, tests and runs `pnpm -r publish --access public`, which publishes every package whose version is not on npm yet, in dependency order, with provenance.

```sh
git checkout main && git pull
git tag v<version>
git push origin v<version>
```

Or publish from a maintainer's machine (npm asks for a one-time password when the account uses two-factor authentication):

```sh
git checkout main && git pull
pnpm install --frozen-lockfile && pnpm build && pnpm test
pnpm -r publish --access public
```

## Check it

```sh
npm view @unisoul-ai/cli version
npx -y @unisoul-ai/cli@<version> --version
```

If one package fails partway, fix the cause and publish again: pnpm skips the packages already on npm at that version.
