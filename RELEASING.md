# Releasing

All `@unisoul-ai` packages share one version and are published together. Internal dependencies use `workspace:*`, which pnpm replaces with the exact version when it publishes.

**Merging a release PR ships it.** A release PR changes only versions (with the CLI and MCP server version constants) and changelogs. When it lands on `main`, the Release workflow (`.github/workflows/publish.yml`) publishes every package to npm and tags the commit `v<version>`. Nobody pushes a tag by hand.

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

6. Merge the PR once CI is green. That publishes the release.

Never bump a package version in any other PR: any version on `main` that isn't on npm yet is published on merge.

## How a release runs

On every push to `main` (and when started by hand from the Actions tab on `main`), the Release workflow runs four jobs:

1. **Plan** fails unless every package is at the same version, then asks npm which packages don't have that version yet. If all of them do, the run ends there: an ordinary merge publishes nothing. If only some do, a merge stops with an error (see below).
2. **Check and pack** installs, builds, type-checks, lints and tests, then packs each package (pnpm turns `workspace:*` into exact versions).
3. **Publish to npm** runs `npm publish` on the missing packages' tarballs, in dependency order, with provenance. It doesn't check out or install anything, so no dependency code runs where the publish credential is available.
4. **Tag and release** creates the `v<version>` tag on the published commit and a GitHub release with generated notes. It is the only job that can write to the repository.

Only one run goes at a time. A merge that lands during a run waits for it; if several land, only the newest waits, and it covers the others.

### Trusted publishing

The workflow publishes with [npm trusted publishing](https://docs.npmjs.com/trusted-publishers): npm swaps the run's GitHub OIDC token for a short-lived credential, so no npm token is stored in the repository. This needs:

- each `@unisoul-ai` package on npmjs.com to list a trusted publisher of type GitHub Actions with organization `unisoul-ai`, repository `unisoul` and workflow `publish.yml`, and no environment;
- `id-token: write` on the publish job, and npm 11.5.1 or newer (the job installs npm 11, because Node 22 ships npm 10).

If the publish step fails with a 401, 403 or 404 from npm, check the trusted publisher settings of the package named in the log. Keep the workflow file named `publish.yml`: renaming it breaks trusted publishing until the settings on npm are updated to match.

Once a release has gone out this way, the old `NPM_TOKEN` repository secret is no longer used: delete it in the repository settings and revoke the token on npmjs.com. Optionally, set each package's publishing access to require two-factor authentication and disallow tokens, so only this workflow can publish.

**A package name that is new on npm** can't use trusted publishing for its first version, because the setting lives on the package. A maintainer publishes the first version from their machine (below), adds the trusted publisher on npmjs.com, and later releases go through the workflow. Until then, the publish job fails at that package on every release.

**Publishing from a maintainer's machine** (and tagging with `git tag v<version> <commit> && git push origin v<version>`) is a fallback only: the packages get no provenance statement. npm asks for a one-time password.

```sh
git checkout <release commit>
pnpm install --frozen-lockfile
pnpm build && pnpm typecheck && pnpm lint && pnpm test
pnpm -r publish --access public --no-git-checks
```

## Check it

```sh
npm view @unisoul-ai/cli version
npx -y @unisoul-ai/cli@<version> --version
```

## If something goes wrong

- **The run stopped partway.** Don't merge anything else yet. Fix the cause, then re-run the failed jobs of that Release run: it publishes the same commit, and only the packages still missing that version. A later merge refuses to finish a half-published version, so the version never mixes code from two commits. Starting Release by hand on `main` overrides that check and publishes from the newest commit.
- **Everything published but the tag step failed.** Tag the published commit by hand: `git tag v<version> <commit> && git push origin v<version>`, then create the GitHub release.
- **A published version is broken.** npm does not allow republishing a version. Release a new patch version, and mark the bad one with `npm deprecate @unisoul-ai/<package>@<version> "<reason>"`.
