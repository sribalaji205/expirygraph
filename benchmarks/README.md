# Benchmarks

Reproducible timing of the validation engine and the SDK on generated models
with 100, 1 000 and 10 000 resources.

```sh
bun run build
node benchmarks/run.mjs          # summary
node benchmarks/run.mjs --json   # full statistics and environment
```

## What is generated

`generate.mjs` builds a model from a seed (mulberry32 PRNG, seed 1), so the
same size always gives the same model:

- **Resources:** N in total. 20 % are credentials (`ttl` 30 min–6 h); the rest
  are signed URLs (`ttl` 5 min–12 h) `BOUNDED_BY` a credential or, 40 % of the
  time, by another URL, forming chains up to 4 deep.
- **Workflow:** N/5 operations (at least 10). Each depends on one or two of
  the previous 20 operations (a DAG with parallel branches), runs 1–20 min, and
  requires 1–3 resources under a random consumption semantics
  (`AT_CONSUMPTION` with a consumption point, `REPEATED_ACCESS` with an access
  interval). 20 % have a queue delay of up to 30 min, 10 % a bounded retry.
- The workflow has a fixed `startAt` and the clock is fixed, so every run
  evaluates the same instants and gets the same verdict and findings.

## What is measured

Per size, after 2 warm-up runs, each run measures:

| Metric | Code timed |
|---|---|
| `coreValidateWorkflow` | `validateWorkflow(model, { clock })`: schema validation, normalization, effective expiry, timeline, requirement checks, rules and de-duplication. |
| `sdkRegisterAll` | `new ExpiryGraph()` plus `registerResource` for every resource. |
| `sdkValidateUncached` | The first `graph.validateWorkflow(workflow)` on a fresh graph (full evaluation of the required resources and their dependencies). |
| `sdkValidateCached` | The same call again with unchanged metadata and clock (served from the verdict cache). |

The script checks that the first SDK call is uncached, the second cached, and
that core and SDK verdicts agree. It reports the median, 95th percentile, min
and max, plus Node version, OS, CPU model, logical cores, memory and peak heap.

Results and the environment they were measured in: [RESULTS.md](RESULTS.md).
