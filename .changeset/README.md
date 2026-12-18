# Changesets

Release notes and version bumps for the publishable packages are recorded
here with [Changesets](https://github.com/changesets/changesets).

- Add one with `bun run changeset` in the pull request that changes a public
  package, and describe the change for users.
- `bun run version-packages` applies pending changesets (bumps versions and
  writes changelogs). Nothing is published from CI: publishing to npm is a
  manual step that needs the maintainer's approval.
- Private workspaces (the examples and the monorepo root) are not versioned.

No changeset is pending: every package is still at its first, unpublished
version (0.1.0), which the first release will publish as-is.
