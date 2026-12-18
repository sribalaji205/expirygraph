# Releasing

Nothing in this repository publishes automatically. These are the steps a
maintainer follows to release the packages to npm. All packages are at
`0.1.0` and have not been published yet.

## What gets published

| Package | npm name | Depends on |
|---|---|---|
| `packages/core` | `@expirygraph/core` | zod |
| `packages/sdk` | `@expirygraph/sdk` | core |
| `packages/adapter-aws` | `@expirygraph/adapter-aws` | core |
| `packages/adapter-jwt` | `@expirygraph/adapter-jwt` | core |
| `packages/adapter-redis` | `@expirygraph/adapter-redis` | core |
| `packages/mcp-server` | `@expirygraph/mcp-server` | core, sdk, @modelcontextprotocol/sdk, zod |
| `packages/analyzer-typescript` | `@expirygraph/analyzer-typescript` | core, typescript |
| `packages/cli` | `expirygraph` | core, commander, yaml; optional peers mcp-server and analyzer-typescript |

Publish in that order: a package's dependencies first.

## One-time setup

- The scoped packages (`@expirygraph/*`) can only be published by members of
  an npm organization named `expirygraph`. Create it at
  <https://www.npmjs.com/org/create> (free for public packages) with the
  maintainer's account, and enable two-factor authentication for publishing.
- The unscoped CLI name `expirygraph` and the scope's package names were
  unclaimed on npm on 18 Dec 2026; check again before the first publish.

## Before a release

1. On an up-to-date `main` with a green CI run, run the full check locally:

   ```sh
   bun install --frozen-lockfile
   bun run verify          # typecheck, lint, tests, license check
   bun run build
   bun run smoke
   bun run pack:check      # what each tarball would contain
   ```

2. Version the packages. Add a changeset for every user-facing change
   (`bun run changeset`), then apply them:

   ```sh
   bun run version-packages
   ```

   For the very first release the packages are already at `0.1.0`, so this
   step can be skipped.

3. Commit the version bump and changelogs, and push.

## Packing

Internal dependencies are written as `workspace:*` in the source manifests.
`bun pm pack` replaces them with the real version numbers; `npm pack` does not.
Always create the tarballs with Bun:

```sh
mkdir -p release
for p in core sdk adapter-aws adapter-jwt adapter-redis mcp-server analyzer-typescript cli; do
  (cd packages/$p && bun pm pack --destination ../../release)
done
```

Check one of them before publishing, for example:

```sh
tar -xOzf release/expirygraph-0.1.0.tgz package/package.json
```

No `workspace:` value may remain in `dependencies` or `peerDependencies`.

## Publishing

Every package sets `publishConfig: { "access": "public", "provenance": true }`.
npm generates provenance only inside a supported CI system (GitHub Actions
with an OIDC token), so publishing from a laptop with these settings fails.
There are two ways to publish.

### Option A: the publish workflow (recommended)

`.github/workflows/publish.yml` publishes from GitHub Actions, with npm
provenance. It only runs when started by hand, only from `main`, and it is a
dry run unless you untick **Dry run**.

One-time setup on GitHub:

1. Create an npm access token that can publish the `expirygraph` package and
   the `@expirygraph` scope (a granular token with read and write access to
   packages; an automation token also works).
2. In the repository settings, create an environment named `npm`, add
   yourself (or another maintainer) as a **required reviewer**, and add the
   token to that environment as the secret `NPM_TOKEN`. Secrets stored on the
   environment are only available to runs that a reviewer has approved.

To release:

1. Make sure `main` has a green CI run and the versions you want.
2. Actions → **Publish to npm** → **Run workflow** on `main`, leave **Dry
   run** ticked, approve the run, and read the log: every package is packed,
   checked and passed to `npm publish --dry-run`.
3. Run it again with **Dry run** unticked and approve it to publish.

The workflow runs the full check (verify, build, smoke, package contents),
then `scripts/publish-packages.mjs`, which:

- packs each package with `bun pm pack`, so `workspace:*` becomes the real
  version;
- refuses a tarball whose name or version differs from the source or that
  still contains a `workspace:` range;
- publishes dependencies first (the order comes from the packages' own
  dependencies, so adding a package needs no workflow change);
- skips any version that is already on npm, so a run that failed halfway can
  simply be started again.

After the first release you can switch to npm's trusted publishing (OIDC,
no token): configure each package on npmjs.com to trust this repository and
the `publish.yml` workflow, then remove the `NPM_TOKEN` secret.

### Option B: from your own machine, without provenance

1. Sign in with two-factor authentication: `npm login`.
2. Remove `"provenance": true` from each package's `publishConfig` in a local,
   uncommitted change (or keep it and accept that npm will refuse).
3. Publish the tarballs in dependency order:

   ```sh
   for f in core sdk adapter-aws adapter-jwt adapter-redis mcp-server analyzer-typescript; do
     npm publish "release/expirygraph-$f-"*.tgz --access public
   done
   npm publish release/expirygraph-0.1.0.tgz --access public
   ```

## After publishing

- Install from the registry in an empty folder and run
  `npx expirygraph --version`, `npx expirygraph init`, and
  `npx expirygraph check expirygraph.yaml`.
- Tag the release (`git tag v0.1.0 && git push --tags`) and add release notes.
- Update the status line on the website and in the README ("not on npm yet").
