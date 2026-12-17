# Implementation plan and status

Each phase ends with: type check, lint, tests, license check, public API
review, known limitations documented, and this status table updated. A phase
does not start while the previous one has a broken build or an unresolved
correctness problem.

| Phase | Scope | Release | Status |
|---|---|---|---|
| 1 | Domain contracts, duration/timestamp utilities, resource registry, temporal graph engine, rules EG001–EG010, tests | v0.1 Temporal validation engine | **Done** (see "Phase 1 result" below) |
| 2 | CLI (`init`, `check`, `graph --format mermaid`, `explain`, `simulate`, `mcp`), YAML/JSON config, structured reports, exit codes 0/1/2/3, example workflows | v0.2 Developer CLI | Not started |
| 3 | Runtime SDK (registry lifecycle, events, cached verdicts, bounded refresh callbacks), generic / AWS / JWT / Redis metadata adapters, checkpoint validation API | v0.3 Runtime SDK | Not started |
| 4 | MCP server (stdio), agent examples A–D, local integration tests | v0.4 AI agent MCP server | Not started |
| 5 | TypeScript pattern analyzer, GitHub Actions integration, benchmarks (100 / 1 000 / 10 000 resources), VitePress docs | v0.5 Automatic discovery | Not started |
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
- Changesets, GitHub Actions and VitePress are not set up yet (Phase 5 per the
  plan; CI can run `bun run verify` as-is).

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

