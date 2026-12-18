# Implementation plan and status

Each phase ends with: type check, lint, tests, license check, public API
review, known limitations documented, and this status table updated. A phase
does not start while the previous one has a broken build or an unresolved
correctness problem.

| Phase | Scope | Release | Status |
|---|---|---|---|
| 1 | Domain contracts, duration/timestamp utilities, resource registry, temporal graph engine, rules EG001–EG010, tests | v0.1 Temporal validation engine | **Done** (see "Phase 1 result" below) |
| 2 | CLI (`init`, `check`, `graph --format mermaid`, `explain`, `simulate`, `mcp`), YAML/JSON config, structured reports, exit codes 0/1/2/3, example workflows | v0.2 Developer CLI | **Done, not released** (see "Phase 2 result" below) |
| 3 | Runtime SDK (registry lifecycle, events, cached verdicts, bounded refresh callbacks), generic / AWS / JWT / Redis metadata adapters, checkpoint validation API | v0.3 Runtime SDK | **Done, not released** (see "Phase 3 result" below) |
| 4 | MCP server (stdio), agent examples A–D, local integration tests | v0.4 AI agent MCP server | **Done, not released** (see "Phase 4 result" below) |
| 5 | TypeScript pattern analyzer, GitHub Actions integration, benchmarks (100 / 1 000 / 10 000 resources), Changesets; VitePress deferred | v0.5 Automatic discovery | **Done, not released** (see "Phase 5 result" below) |
| — | Validated integrations, documented public APIs, stability guarantees | v1.0 Stable open-source release | Not started |

## Phase 1 detail

1. `time/`: duration parser (`"30m"`, `"1h30m"`, `"250ms"`, ISO-8601 `PT…`/`P…D`),
   timestamp parser (ISO-8601 with `Z`/offset, epoch ms), `Clock`, `fixedClock`,
   `ManualClock`, `systemClock`.
2. `model/`: zod input schemas, normalization into an internal model with ms
   values, strict TypeScript types.
3. `security/`: limits, metadata sanitization, id pattern.
4. `graph/`: generic deterministic topological sort with cycle reporting.
5. `engine/`: effective expiry, timeline, requirement checks, `validateWorkflow`,
   `validateOperation`, `validateCheckpoint`.
6. `rules/`: rule interface, EG001–EG010, de-duplication, rule catalog for
   `explain`.
7. `registry.ts`: in-memory resource registry (register, update, remove, list,
   remaining lifetime, effective expiry).
8. Tests: unit tests per module, scenario tests for the spec's examples,
   property tests for temporal invariants.

## Phase 1 result (17 Dec 2026)

All gates were run in a throwaway `node:24.22.3-bookworm-slim` container with
networking disabled, after one `bun install` (bun 1.4.5) with networking on.

| Gate | Command | Result |
|---|---|---|
| Type check | `tsc -p packages/core/tsconfig.json --noEmit` (TypeScript 7.0.2, strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) | 0 errors |
| Lint and format | `biome check .` (Biome 2.6.11) | 37 files, 0 errors |
| Tests | `vitest run` (Vitest 5.1.2) | 7 files, 128 tests passed, 0 failed |
| Coverage | `vitest run --coverage` (core `src/`, commit 6d6fddb) | 94.54% statements, 84.95% branches, 96.11% functions, 95.22% lines |
| Licenses | `node scripts/check-licenses.mjs` | 6 packages installed (MIT 4, Apache-2.0 1, MIT OR Apache-2.0 1): passed |
| Build | `tsc -p packages/core/tsconfig.build.json` | `packages/core/dist` emitted |
| Built-package smoke | `node scripts/smoke-dist.mjs` | spec §10 example → `VIOLATION`, `EG003`, deficit 10m |

Acceptance scenarios A1–A21 in [acceptance-tests.md](acceptance-tests.md) are
automated in `packages/core/test/scenarios.test.ts`,
`registry-checkpoint.test.ts` and `security.test.ts`.

### Public API review

`@expirygraph/core` exports the validation functions (`validateWorkflow`,
`validateOperation`, `validateCheckpoint`, `evaluateModel`, `analyzeModel`),
`ResourceRegistry`, the zod input schemas and their input types, the
normalized model types, time utilities and clocks, limits, sanitization
helpers, the rule interface, built-in rules and the rule catalog. The lower-level
building blocks (`topoSort`, `computeEffectiveExpiries`, `computeTimeline`,
`requiredOffset`, `retryWindow`) are exported for the CLI and SDK layers; they
may change before v1.0.

### Decisions made in Phase 1

- Short-form dependencies (`dependencies: [id]`) mean `BOUNDED_BY` (strict);
  short-form required resources mean `ENTIRE_EXECUTION` (strict). Both are
  stated as assumptions in findings.
- Exact boundary: needed at the expiry instant is a violation (`t < expiresAt`).
- Structural problems (cycles, missing references) are reported once; the
  requirement checks they block are listed in the finding's evidence instead of
  being reported again as `EG002`/`EG008`.
- `EG006` covers missing operations and checkpoint targets too, not only
  resources (named "MISSING_RESOURCE_DEPENDENCY" per the specification).
- Input objects are strict: an unknown field such as `maxDuraton` is an error,
  because silently ignoring it would make the step unbounded.
- A checkpoint resource with a `ttl` but no issue time is `UNKNOWN`, not
  assumed fresh.

### Known limitations (Phase 1)

- No CLI, SDK events, adapters or MCP server yet (Phases 2–4).
- Retries are timed worst case; conditional branches use interval bounds.
- Sliding expiry and refresh-on-use are not modelled.
- Effective-expiry caching exists only in `ResourceRegistry`; time-boundary
  invalidation for cached verdicts is a Phase 3 (SDK) item.
- Changesets, GitHub Actions and VitePress were not set up in Phase 1 (CI and
  Changesets were added in Phase 5; VitePress is deferred, see Phase 5).

## Project website (17 Dec 2026)

A static landing page lives in `site/` and is deployed to GitHub Pages
(`https://sribalaji205.github.io/expirygraph/`) by `.github/workflows/pages.yml`
on pushes to `main` that touch `site/**`. It has no dependencies, no external
requests and no build step: `index.html` (inline CSS and JS), `404.html`,
`robots.txt`, `sitemap.xml`, `.nojekyll`, `og-image.png` (1200×630) and icons.

Before it is live, the repository owner must enable Pages with source
"GitHub Actions" (Settings → Pages). Because this is a project site, crawlers
only read `robots.txt` at the host root (`sribalaji205.github.io/robots.txt`),
so `site/robots.txt` is informational; submit `sitemap.xml` in Google Search
Console instead.

## Phase 2 result (17 Dec 2026)

New package `packages/cli` (npm name `expirygraph`, bin `expirygraph`), with
Commander 15.1.0 (MIT) and yaml 2.9.1 (ISC). Reference: [cli.md](cli.md).

- **Commands:** `init`, `check` (text or `--format json`), `graph --format
  mermaid`, `explain`, `simulate` (text or JSON), `mcp` (planned notice, exit 2),
  plus `--help`, `--version` and `--no-color`.
- **Exit codes:** 0 passed, 1 violations, 2 invalid input or error, 3 `UNKNOWN`.
  `--no-fail-on-unknown` turns 3 into 0; `--now` pins the clock.
- **Config loading:** YAML or JSON by extension, else sniffed. Size checked
  before reading (1 MiB), depth 64, 250 000 values, exactly one YAML document,
  core schema, unknown tags and duplicate keys rejected, alias expansion capped
  at 100, `__proto__` / `constructor` / `prototype` rejected anywhere. Errors
  name the field path; secrets are redacted in errors and reports; reports
  show the file name only.
- **Checkpoint files:** a top-level `checkpoint` (plus optional `resumeAt`)
  runs `validateCheckpoint`.
- **Examples:** `examples/` has four scenarios, each with `unsafe.yaml`
  (exit 1) and `safe.yaml` (exit 0); READMEs show real output.

Checks, all on a Linux x86-64 machine in a container with `--network none` (Node
24.22.3, Bun 1.4.5 for install only):

| Check | Command | Result |
|---|---|---|
| Typecheck | `tsc -p packages/core/tsconfig.json` and `packages/cli/tsconfig.json` (TS 7.0.2) | 0 errors |
| Lint and format | `biome check .` | 68 files, no errors |
| Tests | `vitest run` | 9 files, 182 passed (core 128, CLI 54), 0 failed |
| Coverage | `vitest run --coverage` (core and CLI sources) | 94.82% statements, 84.45% branches, 96.02% functions, 95.69% lines |
| Licenses | `node scripts/check-licenses.mjs` | 58 packages, passed (only the documented `lightningcss` test-tool exception) |
| Build | `bun run build` (core, CLI, executable bit) | OK |
| Smoke | `scripts/smoke-dist.mjs`, `scripts/smoke-cli.mjs` under plain Node | core §10 example VIOLATION; all 8 example files give the expected exit code; a reader closing the pipe early keeps exit 1 without an EPIPE crash (9/9 ok) |

Core was not changed in Phase 2.

### Decisions made in Phase 2

- The CLI needs Node 22.12 or newer (Commander 15's minimum); the core library
  still supports Node 20.
- `UNKNOWN` fails by default (exit 3), as the spec requires that missing
  information is never treated as safe.
- YAML documents after the first are an error: `parseDocument` would silently
  ignore them.
- The `yaml` library's own warnings are silenced and turned into errors,
  because Node's warning output could quote parts of the input.
- Tests and typecheck resolve `@expirygraph/core` to its source (Vitest alias,
  TS `paths`), so no build is needed before testing; the build and smoke runs
  use the real package entry points.
- `graph` is for workflow files only; `simulate` shows requirement rows only
  for workflow files.

### Known limitations (Phase 2)

- Not published to npm; run from source (`node packages/cli/dist/bin.js`).
- No config discovery, watch mode or multi-file workflows.
- Messages from core use offsets from the workflow start, so for checkpoint
  files (which start at `resumeAt`) an expired resource reads like
  "expired at -2h, before resume at +0ms".
- `mcp` is a placeholder until Phase 4.

## Phase 3 result (18 Dec 2026)

New packages: `@expirygraph/sdk`, `@expirygraph/adapter-aws`,
`@expirygraph/adapter-jwt`, `@expirygraph/adapter-redis`, and the runnable
`examples/sdk-worker`. Core gained only the adapter contract (types and two
helpers, `packages/core/src/adapters.ts`); no core behaviour changed.

All checks ran on a Linux x86-64 machine in a throwaway `node:24.22.3-bookworm-slim`
container with `--network none` (network only for `bun@1.4.5 install`):

| Check | Command | Result |
|---|---|---|
| Typecheck | `tsc --noEmit` for core, sdk, adapter-aws, adapter-jwt, adapter-redis, cli and the example (TS 7.0.2) | 0 errors |
| Lint and format | `biome check .` | 103 files, no errors |
| Tests | `vitest run` | 16 files, 255 passed (core 128, CLI 54, SDK 40, AWS 15, JWT 13, Redis 5), 0 failed |
| Coverage | `vitest run --coverage` | 95.33% statements, 85.55% branches, 97.9% functions, 96.29% lines |
| Licenses | `node scripts/check-licenses.mjs` | 58 packages, passed; no new third-party dependencies; only the `lightningcss` test-tool exception |
| Build | all packages in dependency order | OK |
| Smoke | `smoke-dist.mjs`, `smoke-cli.mjs` (9/9), `smoke-sdk.mjs` (5/5) under plain Node | all pass |
| Lockfile | `bun install --frozen-lockfile` | no changes |

### Decisions made in Phase 3

- **Adapter contract in core.** `ResourceAdapter`/`AdapterResult` are types
  plus `adapterSuccess`/`adapterUnknown`. Keeping them in core lets adapter
  packages depend on core only (not on the SDK), and the SDK, CLI or any other
  caller can use the same contract. No runtime behaviour was added to core.
- **Semantics required.** The SDK's `RequirementSpec` makes `semantics`
  mandatory in the types and checks it at runtime; core's conservative default
  is never used through the SDK.
- **Closure-only evaluation.** A validation includes only the resources the
  target requires and their dependencies, so unrelated resources cannot change
  its result and cache invalidation can be per resource.
- **Cache boundary.** `validUntil` is computed from the analysis: effective
  expiries (minus clock skew), and for workflows that start "now", every
  requirement margin and the counterfactual margins rules use to choose an
  explanation. Absolute operation windows with a relative start, and custom
  rules, disable time-based reuse. A fast-check property (300 runs) compares
  cached and fresh results over time.
- **Refresh pins.** Replacing a resource pins everything `BOUNDED_BY` it to the
  old instance's expiry until it is re-issued itself, so a refreshed credential
  does not make a URL signed with the old one look valid.
- **Strict adapters.** Session-signed presigned URLs without a linked
  credential, JWTs without `exp`, missing Redis keys and long-term AWS keys are
  `UNKNOWN`. Redis keys without expiry are explicit `NEVER`.
- **Free-text redaction in the SDK** replaces whole URLs (not just query
  strings) in provenance details and refresh failure reasons, since a host or
  object path can be sensitive.
- **Listener errors** propagate to the caller (like Node's `EventEmitter`),
  after the state change.

### Known limitations (Phase 3)

- Checkpoint validations are not cached; cached reports keep their original
  numbers (`evaluatedAt`, available lifetime).
- JWT `nbf` is recorded but not modelled; JWE tokens are `UNKNOWN`.
- SigV4A (`AWS4-ECDSA-P256-SHA256`) presigned URLs are `UNKNOWN`.
- Not published to npm.

## Phase 4 result (18 Dec 2026)

New: `@expirygraph/mcp-server` (bin `expirygraph-mcp`) on the official MCP
TypeScript SDK 1.32.2, the CLI's `expirygraph mcp` command (lazy import), the
agent examples in `examples/agents` (A–D) and `scripts/smoke-mcp.mjs`.
Reference: [mcp.md](mcp.md).

All checks ran on a Linux x86-64 machine in a throwaway `node:24.22.3-bookworm-slim`
container with `--network none` (network only for `bun@1.4.5 install`):

| Check | Command | Result |
|---|---|---|
| Typecheck | `tsc --noEmit` for every package, both examples (TS 7.0.2) | 0 errors |
| Lint and format | `biome check .` | 123 files, no errors |
| Tests | `vitest run` | 17 files, 292 passed (core 128, CLI 57, SDK 40, AWS 15, JWT 13, Redis 5, MCP server 34), 0 failed |
| Coverage | `vitest run --coverage` | 94.5% statements, 85.18% branches, 96% functions, 95.71% lines |
| Licenses | `node scripts/check-licenses.mjs` | 148 packages, passed (MIT 127, ISC 9, BSD-3 3, BSD-2 1, Apache-2.0 4, MIT OR Apache-2.0 2); only the existing `lightningcss` test-tool exception |
| Build | all packages in dependency order | OK |
| Smoke | `smoke-dist.mjs`, `smoke-cli.mjs` (9/9), `smoke-sdk.mjs` (5/5), `smoke-mcp.mjs` (17/17) under plain Node | all pass |
| Lockfile | `bun install --frozen-lockfile` | no changes |

`smoke-mcp.mjs` drives the built server with raw JSON-RPC over real stdio
(initialize, nine tools listed, the spec §10 workflow → `VIOLATION` EG003 with a
10-minute deficit, a signed URL refused with `SECRET_REFUSED` and not stored or
echoed, stderr holding only diagnostics, exit 0 on stdin close, an oversized
message refused), checks `expirygraph mcp` through the built CLI, and runs the
four agent examples (each `VIOLATION` → refresh → `VALID`, no token or URL in
the output).

### Decisions made in Phase 4

- **MCP SDK dependencies.** The MCP SDK brings 90 transitive packages (an HTTP
  stack among them, unused by the stdio transport). All have permissive
  licenses; no new exception was added.
- **`expirygraph mcp` loads the server lazily.** The CLI imports
  `@expirygraph/mcp-server` only inside the `mcp` command, so other commands
  never load the MCP SDK. The server is an optional peer dependency: without it
  the command prints an install hint and exits 2.
- **Own tool schemas.** Tool inputs are zod schemas in the server package
  (strict nested objects, required `semantics` on every requirement). Core
  validates again when the SDK stores or evaluates anything.
- **Refuse, don't sanitize.** The SDK sanitizes metadata; the MCP layer refuses
  any argument that looks like a token, key, signed URL or URL with a query
  string, or sits under a secret-named metadata key, so an agent learns that it
  sent a secret. Error messages name the field, never the value.
- **Smaller session limits** than the library defaults (1 000 resources, 500
  operations, depth 200), a 256 KiB argument cap and a 1 MiB stdio message cap,
  because agents call these tools in loops.
- **`check_resource` boundary.** Needing a resource for exactly its remaining
  lifetime is a `VIOLATION` with `deficitMs: 0`, matching the engine's rule that
  a resource is valid only strictly before its expiry.
- **`recommend_refresh` targets the dependency.** For EG003 it recommends the
  bounding credential as well as the resource, since refreshing only the URL
  does not help. It never performs anything (`performed: false`).

### Known limitations (Phase 4)

- Stdio only: no HTTP transport, authentication or multi-client sessions.
- State is in memory and ends with the process.
- No refresh or rotation tools by design; the application refreshes and calls
  `update_resource`.
- An oversized stdio message makes the transport drop the session; the client
  must reconnect.
- Tool outputs have no declared `outputSchema` yet; the structure is documented
  in mcp.md and covered by tests.

## Phase 5 result (18 Dec 2026)

New: `@expirygraph/analyzer-typescript` and the CLI's `expirygraph analyze`
command (lazy import, optional peer dependency), analyzer fixtures and
`scripts/smoke-analyze.mjs`, `benchmarks/` (seeded generator, runner, results),
`.github/workflows/ci.yml`, and Changesets configuration. References:
[analyzer.md](analyzer.md), [../benchmarks/RESULTS.md](../benchmarks/RESULTS.md).

All checks ran on a Linux x86-64 machine in a throwaway
`node:24.22.3-bookworm-slim` container with `--network none` (network only for
`bun@1.4.5 install`):

| Check | Command | Result |
|---|---|---|
| Typecheck | `bun run typecheck` (every package and both examples, TS 7.0.2) | 0 errors |
| Lint and format | `biome check .` | 145 files, no errors |
| Tests | `vitest run` | 19 files, 328 passed (core 128, CLI 64, SDK 40, AWS 15, JWT 13, Redis 5, MCP server 34, analyzer 27, license checker 2), 0 failed |
| Coverage | `vitest run --coverage` | 92.71% statements, 83.94% branches, 95.49% functions, 94.35% lines |
| Licenses | `node scripts/check-licenses.mjs` | 184 packages, passed (MIT 161, ISC 10, BSD-3 3, BSD-2 1, Apache-2.0 5, MIT OR Apache-2.0 2); only the existing `lightningcss` test-tool exception |
| Build | `bun run build` (analyzer before CLI) | OK |
| Smoke | `smoke-dist`, `smoke-cli` (9/9), `smoke-sdk` (5/5), `smoke-mcp` (17/17), `smoke-analyze` (8/8) under plain Node | all pass |
| Lockfile | `bun install --frozen-lockfile` | no changes |
| Benchmarks | `node benchmarks/run.mjs --json` (2 CPUs, 2 GiB) | see [RESULTS.md](../benchmarks/RESULTS.md) |

Benchmark medians at the end of Phase 5 (core `validateWorkflow`): 1.74 ms
for 100 resources, 32.44 ms for 1 000, 1 317.26 ms for 10 000; cached SDK
re-checks 0.12 ms, 1.00 ms and 13.76 ms. The host is shared; an earlier run
measured up to about 1.8× slower. These were superseded by the
remediation-lookup fix below.

### Decisions made in Phase 5

- **Parser: TypeScript compiler API from `typescript@6.0.3`, not ts-morph.**
  The repository builds with TypeScript 7.0.2, whose npm package exposes only
  an unstable JavaScript API. The analyzer needs only the syntax tree, so it
  depends on the last JavaScript-based TypeScript (Apache-2.0, no
  dependencies) and calls `ts.createSourceFile`. ts-morph bundles its own
  TypeScript copy plus five dependencies for type checking and project loading
  that a syntactic matcher does not use.
- **Matched by import, one file at a time.** Calls count only when the callee
  is imported from the named library (or, for Redis and BullMQ, the file
  imports it). Constants resolve only when declared once in the same file. No
  type information, no cross-file flow.
- **Certainty.** `explicit` for literals in the call; `inferred` for resolved
  constants and documented library defaults (the 900 s presigned-URL default).
  Runtime values are `UNKNOWN` limitations with a reason, never a value.
- **Output is a partial configuration.** The analyzer does not know execution
  order, so it emits resource contracts (core schema-valid, `provenance:
  inferred`) and operation hints, not a workflow. A Redis key written with
  several TTLs is modelled with the shortest.
- **`analyze` exits 0 when it ran.** Analysis is not validation; the verdict
  comes from `check` once a workflow is added.
- **CI** runs install with a frozen lockfile, typecheck, lint, tests, the
  license check, the build and every smoke script on push and pull request to
  `main`, with `contents: read` and cancel-in-progress for pull requests.
  Actions pinned to current majors (checked against GitHub releases on
  18 Dec 2026): `actions/checkout@v7`, `oven-sh/setup-bun@v2` (Bun 1.4.5),
  `actions/setup-node@v7` (Node 24).
- **Changesets** (`@changesets/cli` 3.2.0, MIT) with `access: public` and
  private workspaces not versioned. No changeset is added: every package is at
  its first, unpublished version 0.1.0. No publish workflow; publishing needs
  the maintainer's approval.
- **VitePress deferred.** The landing page in `site/` is the project website
  and the Markdown docs render on GitHub. A VitePress site would add a
  build toolchain and dependencies for content that is already readable; it
  can be added before v1.0 if the docs outgrow GitHub rendering.

### Found and fixed in Phase 5

- **License checker missed non-hoisted package versions.** It walked Bun's
  hoisted view (`node_modules/.bun/node_modules`), which links one version per
  name, so a second version of a package was never checked (for example
  `typescript@6.0.3` next to 7.0.2, and `content-type@2.1.0`, already
  installed through the MCP SDK). It now walks every
  `.bun/<name>@<version>` entry as well. `tests/check-licenses.test.ts` (a
  store with an MIT and a GPL version of one package) failed before the fix and
  passes after; the fixed checker sees a strict superset of the old 148
  packages. Both newly seen packages have permissive licenses.

### Known limitations (Phase 5)

- The analyzer recognises only the patterns in [analyzer.md](analyzer.md),
  within a single file and without type information.
- **Superlinear validation with many findings** (fixed after Phase 5, see
  below). `refreshOr` in `packages/core/src/rules/builtin.ts` found each
  finding's resource with a linear search, `O(findings × resources)`: about
  62 % of a 10 000-resource run in a CPU profile.
- Benchmarks ran on a shared machine; absolute numbers vary between runs.
- The CI workflow has not run on GitHub yet (it runs on the next push).
- `changeset status` needs git and was not run in the network-less test
  container; the configuration was checked with `changeset version`, which
  read it and found no pending changesets.

## Initial release acceptance criteria (spec §22)

| Criterion | Status | Evidence |
|---|---|---|
| A user can install and run the CLI locally | Met from source; not on npm | `bun install`, `bun run build`, `node packages/cli/dist/bin.js …`; `smoke-cli` runs the built CLI on 8 example files (exit codes 0/1) plus an early-closed pipe |
| The engine detects dependency-based expiration | Met | A1/A3 in `packages/core/test/scenarios.test.ts` (EG003, deficit 10m; `REQUIRED_AT_ISSUE` valid); `smoke-dist` on the built package |
| Sequential and parallel workflow cases work | Met | A1, A4–A6 (sequential), A14 (join waits for the slower branch), A15 (conditional) in `scenarios.test.ts` |
| Missing information produces UNKNOWN | Met | A7–A9 (EG008, EG002 unknown, EG006); CLI exit 3 tests in `packages/cli/test/cli.test.ts`; analyzer `UNKNOWN` limitations |
| Resource semantics affect validation correctly | Met | A11 (four semantics on one resource), A12 (exact boundary) |
| SDK integration works in a sample application | Met | `examples/sdk-worker` (VIOLATION EG003 → authorized refresh → VALID), `smoke-sdk` 5/5 |
| MCP tools can be invoked by a local client | Met | `smoke-mcp` 17/17 (raw JSON-RPC over stdio), agent example A with the official MCP client, session isolation tests in `packages/mcp-server/test` |
| Checkpoint validation detects stale resources | Met | A16 and A17 (EG009) in `packages/core/test`; `examples/checkpoint-resume`; agent example B |
| No real secrets are stored or logged | Met (tested) | A21 in `packages/core/test/security.test.ts`; SDK redaction tests; MCP `SECRET_REFUSED` tests and smoke; analyzer safety tests; all fixtures synthetic |
| All acceptance scenarios pass | Met | A1–A25 in [acceptance-tests.md](acceptance-tests.md) map to tests in core (A1–A21), CLI (A22), SDK (A23) and MCP server/agents (A24, A25); full suite 328/328 |
| The repository includes usable documentation | Met | README, ARCHITECTURE, docs/ (cli, sdk, adapters, mcp, analyzer), examples with real output, benchmarks/RESULTS.md, CONTRIBUTING, SECURITY |

What remains for v1.0: publishing to npm (needs the maintainer's approval;
the packages are ready, see below). The documentation site is built and
deployed with the website.

## After Phase 5: remediation-lookup fix

`refreshOr` now looks resources up through an index by id built once per model
(a `WeakMap` keyed by the read-only model), so the rules add `O(findings)`
instead of `O(findings × resources)`. No public API changed.

| Check | Result |
|---|---|
| Output unchanged | SHA-256 of the full JSON report identical before and after for the seeded 100, 1 000 and 10 000-resource models |
| Core `validateWorkflow`, 10 000 resources (old vs new, run alternately twice) | 2 133.12 / 1 484.33 ms → 290.29 / 261.10 ms |
| Official run (new build) | 2.01 ms (100), 24.10 ms (1 000), 252.33 ms (10 000); cached SDK 0.14 / 0.95 / 19.58 ms |

Details in [benchmarks/RESULTS.md](../benchmarks/RESULTS.md).

## v1.0 readiness (18 Dec 2026)

**npm packages: ready, not published.** Every publishable package has
complete metadata (description, keywords, Apache-2.0, repository with its
directory, homepage, bugs, engines, a `files` whitelist, exports and types,
`publishConfig` with public access and provenance). Source maps now embed
their TypeScript sources (`inlineSources`), so the shipped maps work without
`src/`. `scripts/check-pack.mjs` (`bun run pack:check`, also in CI) checks
each tarball's contents and metadata.

| Check | Result |
|---|---|
| `bun run pack:check` | 8/8 packages ok; packed sizes 6.7 kB (adapter-redis) to 95.2 kB (core) |
| Negative check | Adding `src` to a package's `files` makes it fail ("must not ship src/index.ts") |
| Real install | Tarballs from `bun pm pack` (internal `workspace:*` versions rewritten to `0.1.0`) installed into an empty project; then, offline: `npx expirygraph --version` → 0.1.0; `check` → EG003 on the unsafe example, exit 0 on the safe one; ESM imports of core, sdk and the three adapters; `expirygraph-mcp` answers `initialize`; `expirygraph analyze` finds the presigned-URL fact |

Release steps: [releasing.md](releasing.md). Nothing publishes automatically.

**Documentation site: decided and built.** VitePress 1.6.4 (MIT) depends on
`@iconify-json/simple-icons`, licensed CC0-1.0 (a public-domain dedication).
The maintainer approved it as a second named dev-tool exception; it is used
only to build the docs and the licence check still fails if a published
package ever depends on it. See "Documentation site" below.

**Website.** The landing page now has a "What's inside" overview of the five
parts with a one-line example and docs link each, a "Use with AI agents"
section with the Claude Desktop and Claude Code configuration, a CI link and
the updated roadmap. Lighthouse 13.9.0 (local static server, 2 CPUs): mobile
Performance 94 / 100 / 100 over three runs (Accessibility, Best Practices and
SEO 100 every run); desktop 100 in all four categories every run.

## Documentation site (18 Dec 2026)

The VitePress site at
[sribalaji205.github.io/expirygraph/docs](https://sribalaji205.github.io/expirygraph/docs/)
is built from `docs/` and deployed with the landing page by the Pages
workflow (landing page at the root, docs under `docs/`).

- Pages: getting started (spec §19, with output from real runs),
  troubleshooting (real error messages), the rule reference generated from
  `RULE_CATALOG` (`scripts/gen-rules-doc.mjs`; `tests/rules-doc.test.ts` fails
  if it drifts), CLI, SDK, adapters, MCP server, analyzer, architecture,
  security, benchmarks, acceptance tests, roadmap, releasing and this plan.
  Architecture, security and benchmarks include the repository files, so there
  is one source for each.
- Links written for GitHub are rewritten at build time: repository Markdown
  with a page on the site goes to that page, other files go to GitHub. Heading
  anchors use GitHub-style slugs, so the same links work in both places.
- Local search, sitemap (`docs/sitemap.xml`, listed in the site's sitemap
  index), canonical URLs and a meta description per page. Fonts are bundled;
  no external scripts, styles or fonts.
- The docs are not part of any npm package (`bun run pack:check` still checks
  every tarball).
- VitePress 1.6.4 brings 115 packages; the licence check passes with the two
  named dev-tool exceptions (`lightningcss`, `@iconify-json/simple-icons`).

