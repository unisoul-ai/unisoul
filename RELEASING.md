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

Publish from GitHub Actions. The Publish workflow (`.github/workflows/publish.yml`) runs on a `v*` tag. It checks that the tag matches every package version, builds, tests and runs `pnpm -r publish --access public`, which publishes every package whose version is not on npm yet, in dependency order, with provenance.

```sh
git checkout main && git pull
git tag v<version>
git push origin v<version>
```

The workflow can also be started by hand from the Actions tab. Pick the `v<version>` tag as the ref: on a branch the tag check stops the run.

### Trusted publishing

The workflow publishes with [npm trusted publishing](https://docs.npmjs.com/trusted-publishers): npm swaps the run's GitHub OIDC token for a short-lived credential, so no npm token is stored in the repository. This needs:

- each `@unisoul-ai` package on npmjs.com to list a trusted publisher of type GitHub Actions with organization `unisoul-ai`, repository `unisoul` and workflow `publish.yml`, and no environment;
- `id-token: write` in the workflow, and npm 11.5.1 or newer (the workflow installs npm 11, because Node 22 ships npm 10). `pnpm publish` packs each package and hands the tarball to that npm.

If the publish step fails with a 401, 403 or 404 from npm, check the trusted publisher settings of the package named in the log. Renaming `publish.yml` breaks trusted publishing until the settings on npm are updated to match.

Once a release has gone out this way, the old `NPM_TOKEN` repository secret is no longer used: delete it in the repository settings and revoke the token on npmjs.com. Optionally, set each package's publishing access to require two-factor authentication and disallow tokens, so only this workflow can publish.

**A package name that is new on npm** can't use trusted publishing for its first version, because the setting lives on the package. A maintainer publishes the first version from their machine (below), adds the trusted publisher on npmjs.com, and later releases go through the workflow.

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
