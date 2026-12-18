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

### Option A: a GitHub Actions workflow you run by hand (recommended)

Create the workflow below in a pull request, review it, and run it manually
from the Actions tab when you want to release. It needs an npm automation
token stored as the `NPM_TOKEN` repository secret and runs in a protected
`npm` environment, so a reviewer must approve each run.

```yaml
name: Publish to npm
on: workflow_dispatch
permissions:
  contents: read
  id-token: write      # provenance
jobs:
  publish:
    runs-on: ubuntu-latest
    environment: npm    # add required reviewers to this environment
    steps:
      - uses: actions/checkout@v7
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: 1.4.5
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          registry-url: https://registry.npmjs.org
      - run: bun install --frozen-lockfile
      - run: bun run verify && bun run build && bun run smoke && bun run pack:check
      - name: Pack with Bun (rewrites workspace versions)
        run: |
          mkdir -p release
          for p in core sdk adapter-aws adapter-jwt adapter-redis mcp-server analyzer-typescript cli; do
            (cd packages/$p && bun pm pack --destination ../../release)
          done
      - name: Publish in dependency order
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
        run: |
          for f in core sdk adapter-aws adapter-jwt adapter-redis mcp-server analyzer-typescript; do
            npm publish "release/expirygraph-$f-"*.tgz --provenance --access public
          done
          npm publish release/expirygraph-0.1.0.tgz --provenance --access public
```

The last line names the CLI tarball for `0.1.0`; change it to the version
being released.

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
