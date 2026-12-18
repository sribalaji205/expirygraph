# Benchmark results

Measured on 18 Dec 2026 with `node benchmarks/run.mjs --json` (raw output in
[results.json](results.json)), commit base 9a57a22 plus the Phase 5 changes.

## Environment

| | |
|---|---|
| CPU | AMD Ryzen 5 7520U (8 logical cores on the host) |
| Container limits | 2 CPUs, 2 GiB memory (`docker run --cpus=2 --memory=2g --network none`) |
| Host memory | 14.4 GiB total; the host ran other workloads during the runs |
| OS | Linux 7.3.0 x64, image `node:24.22.3-bookworm-slim` |
| Node.js | v24.22.3 |
| Peak heap | 130 MiB |
| Generator | seed 1, 2 warm-up runs; 30 / 20 / 10 measured runs for 100 / 1 000 / 10 000 resources |

## Results (milliseconds)

| Resources | Operations | Findings | Core `validateWorkflow` median (p95) | SDK register all median (p95) | SDK validate, uncached median (p95) | SDK validate, cached median (p95) |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 20 | 4 | 1.74 (3.32) | 0.63 (1.39) | 1.50 (3.44) | 0.12 (0.25) |
| 1 000 | 200 | 237 | 32.44 (41.93) | 5.33 (8.18) | 27.32 (35.07) | 1.00 (1.43) |
| 10 000 | 2 000 | 3 844 | 1 317.26 (1 429.39) | 49.01 (69.58) | 861.49 (947.38) | 13.76 (25.96) |

Every generated model ends in `VIOLATION`: random lifetimes and timings make
many requirements fail on purpose, so the rules and explanations run for
thousands of findings, which is the expensive path.

**Run-to-run variance.** The host is shared, so absolute numbers move between
runs. An earlier run the same day, on the same build and model, measured core
medians of 4.06 ms, 47.19 ms and 2 390.86 ms, and SDK cached medians of
0.18 ms, 1.36 ms and 27.97 ms: up to about 1.8× slower than the table above.
Compare sizes within one run, not across machines.

## Reading the numbers

- **100 and 1 000 resources** validate in milliseconds. A cached repeat check is
  about 12× (100), 27× (1 000) and 63× (10 000) cheaper than the uncached one.
- **10 000 resources with 3 844 findings** take 0.9–1.3 s for a full
  evaluation. Time grows faster than linearly from 1 000 to 10 000 (about 40×
  for 10× the input).
- **Why.** A CPU profile of one 10 000-resource core validation puts about 62 %
  of the time in `refreshOr` in `packages/core/src/rules/builtin.ts`. It looks
  up the resource with `model.resources.find(...)` for every finding, which is
  `O(findings × resources)` (up to about 38 million comparisons here). Indexing
  resources by id would make that step `O(findings)`; it is recorded as a known
  limitation and not changed in this phase. The next items in the profile are
  timestamp formatting for explanations (6 %) and garbage collection (4 %).
- **SDK uncached is below core** because the SDK evaluates only the resources
  the workflow requires plus their dependencies, not every registered resource.

## Complexity (from [ARCHITECTURE.md §3.7](../ARCHITECTURE.md#37-complexity))

With `R` resources, `D` dependency edges, `O` operations, `E` operation edges
and `Q` requirements, the engine phases are `O(R + D + O + E + Q)`. The
measured superlinear growth comes from the remediation lookup above
(`O(F × R)` for `F` findings), which is outside that bound until it is fixed.
