# Benchmark results

Measured on 18 Dec 2026 with `node benchmarks/run.mjs --json` (raw output in
[results.json](results.json)), on commit 2875f1e plus the remediation-lookup
fix (resources indexed by id).

## Environment

| | |
|---|---|
| CPU | AMD Ryzen 5 7520U (8 logical cores on the host) |
| Container limits | 2 CPUs, 2 GiB memory (`docker run --cpus=2 --memory=2g --network none`) |
| Host memory | 14.4 GiB total; the host ran other workloads during the runs |
| OS | Linux 7.3.0 x64, image `node:24.22.3-bookworm-slim` |
| Node.js | v24.22.3 |
| Peak heap | 129 MiB |
| Generator | seed 1, 2 warm-up runs; 30 / 20 / 10 measured runs for 100 / 1 000 / 10 000 resources |

## Results (milliseconds)

| Resources | Operations | Findings | Core `validateWorkflow` median (p95) | SDK register all median (p95) | SDK validate, uncached median (p95) | SDK validate, cached median (p95) |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 20 | 4 | 2.01 (4.02) | 0.72 (1.88) | 1.78 (4.10) | 0.14 (0.24) |
| 1 000 | 200 | 237 | 24.10 (37.84) | 4.79 (8.60) | 23.26 (43.39) | 0.95 (1.49) |
| 10 000 | 2 000 | 3 844 | 252.33 (268.20) | 54.28 (87.50) | 270.15 (347.21) | 19.58 (24.01) |

Every generated model ends in `VIOLATION`: random lifetimes and timings make
many requirements fail on purpose, so the rules and explanations run for
thousands of findings, which is the expensive path.

**Run-to-run variance.** The host is shared, so absolute numbers move between
runs (earlier runs the same day differed by up to about 1.8×). Compare sizes
within one run, not across machines.

## Before and after the remediation-lookup fix

Same model, same limits, the old and new builds run alternately twice
(core `validateWorkflow` median, ms; both runs shown):

| Resources | Before | After |
|---:|---:|---:|
| 100 | 3.20, 1.73 | 2.11, 1.97 |
| 1 000 | 44.39, 28.09 | 25.12, 23.26 |
| 10 000 | 2 133.12, 1 484.33 | 290.29, 261.10 |

Full validation reports are byte-identical before and after (SHA-256 of the
JSON report for all three sizes), so the fix changes speed only.

## Reading the numbers

- **100 and 1 000 resources** validate in milliseconds. A cached repeat check is
  about 13× (100), 24× (1 000) and 14× (10 000) cheaper than the uncached one.
- **10 000 resources with 3 844 findings** take about 0.25–0.3 s for a full
  evaluation, roughly 10× the 1 000-resource time for 10× the input (16× more
  findings).
- **What changed.** A CPU profile of a 10 000-resource validation used to put
  about 62 % of the time in `refreshOr` in `packages/core/src/rules/builtin.ts`,
  which looked up each finding's resource with a linear search
  (`O(findings × resources)`, up to about 38 million comparisons here). It now
  uses an index by id built once per model, so that step is `O(findings)`.
- **SDK uncached is below core** because the SDK evaluates only the resources
  the workflow requires plus their dependencies, not every registered resource.

## Complexity (from [ARCHITECTURE.md §3.7](../ARCHITECTURE.md#37-complexity))

With `R` resources, `D` dependency edges, `O` operations, `E` operation edges
and `Q` requirements, the engine phases are `O(R + D + O + E + Q)`, and the
rules add `O(F)` for `F` findings (the remediation lookup is an index by id).
