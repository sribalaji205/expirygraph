# Contributing to ExpiryGraph

Thank you for helping. This project values correctness and explainability over
feature count.

## Setup

```sh
bun install
bun run verify   # typecheck + lint + tests + license check
```

`bun run build` builds every package into its `dist`; `bun run smoke` runs the
built packages, CLI, SDK example, MCP server and analyzer under plain Node;
`bun run pack:check` checks what each package would put in its npm tarball.
CI (`.github/workflows/ci.yml`) runs the same steps on every push and pull
request to `main`: frozen-lockfile install, typecheck, lint, tests, license
check, build, smoke tests and the package-contents check. Release steps are in
[docs/releasing.md](docs/releasing.md).

## Ground rules

- **Deterministic core.** No wall-clock reads (inject a `Clock`), no timers, no
  network, file system or environment access in `@expirygraph/core`.
- **Never treat missing information as safe.** If a bound cannot be computed,
  the result is `UNKNOWN` with a reason.
- **Tests first for behaviour changes.** Add a failing test, then the fix. Use
  `fixedClock` / `ManualClock`; never sleep. Prefer meaningful assertions over
  coverage numbers; use `fast-check` for temporal invariants.
- **Rules stay independently testable.** A rule reads the `RuleContext` and
  returns findings; it does not compute timing itself.
- **No secrets.** Never log, store or echo tokens, signed URLs or credentials,
  including in test fixtures that could be mistaken for real ones.
- **Dependencies:** only permissive licenses (MIT, Apache-2.0, BSD-2/3, ISC,
  0BSD). `bun run licenses` must pass. Pin exact versions and avoid adding a
  dependency when a few lines of code suffice. There are two named exceptions,
  both build or test tooling that is never shipped: `lightningcss` (MPL-2.0),
  which Vitest needs through Vite at test time, and `@iconify-json/simple-icons`
  (CC0-1.0, a public-domain dedication), icon data VitePress needs to build the
  docs site. The check fails if either ever becomes a runtime dependency of a
  published package. New exceptions need a written reason in
  `scripts/check-licenses.mjs` and the maintainer's approval.
- **Public API changes** need a changeset (`bun run changeset`) and doc
  updates in the same pull request. Publishing to npm is a manual step for the
  maintainer; there is no publish workflow.

## Adding a rule

1. Implement `Rule` (`id`, `code`, `title`, `description`, `priority`,
   `evaluate`).
2. Give findings a `dedupeKey`; requirement-level findings use
   `req:<operation>:<resource>` so the most specific rule wins.
3. Add unit tests for the rule alone and a scenario test through
   `validateWorkflow`.
4. Document it in `ARCHITECTURE.md` and the README rule table.

## Reporting security issues

See [SECURITY.md](SECURITY.md). Please do not open public issues for
vulnerabilities.
