# Acceptance tests

Each scenario has an automated test. "Phase" is where the test first exists.
Scenario tests for the engine live in `packages/core/test/scenarios.test.ts`.

| # | Scenario | Expected | Phase |
|---|---|---|---|
| A1 | Signed URL (60m) bounded by STS credentials (30m); download starts at 40m (`START_ONLY`) | `VIOLATION`, `EG003`, deficit 10m, path `input-video → signing-credential` | 1 |
| A2 | Same as A1 with credentials of 90m | `VALID` | 1 |
| A3 | Same as A1 but the dependency is `REQUIRED_AT_ISSUE` | `VALID` (credentials need only be valid at issue) | 1 |
| A4 | Presigned URL waits in a queue (`queueDelay.max` 50m, TTL 45m) | `VIOLATION`, `EG004` | 1 |
| A5 | Retry: 3 attempts × 10m, backoff 5m, token TTL 25m, `START_ONLY` | `VIOLATION`, `EG005` (first attempt fine) | 1 |
| A6 | Human approval (`kind: approval`, `maxDuration` 48h) before a step using a 24h URL | `VIOLATION`, `EG002`, explanation names the approval | 1 |
| A7 | Operation with no `maxDuration` before a consumer of a 1h token | `UNKNOWN`, `EG008`, names the unbounded operation | 1 |
| A8 | Resource with no expiry information | `UNKNOWN`, `EG002` with unknown verdict | 1 |
| A9 | Resource depends on an undeclared resource | `UNKNOWN`, `EG006` | 1 |
| A10 | Resource cycle `a → b → a`; operation cycle | `EG007` for each, involved ids listed | 1 |
| A11 | Same resource, four semantics, operation 0–20m, expiry at 10m | `START_ONLY` valid; `ENTIRE_EXECUTION` violation; `AT_CONSUMPTION` at 5m valid / at 15m violation; `REPEATED_ACCESS` offsets [0, 12m] violation | 1 |
| A12 | Exact boundary: required instant == expiry | `VIOLATION` with deficit 0; one ms earlier → `VALID` | 1 |
| A13 | Clock skew tolerance 2m turns a 1m margin into a violation | `VIOLATION` | 1 |
| A14 | Parallel branches: join waits for the slower branch | Consumer start = slower branch end | 1 |
| A15 | Conditional branch: skipped branch lowers earliest start, taken branch raises latest start; finding carries branch assumption | as described | 1 |
| A16 | Checkpoint with `maxResumeDelay` makes a later step miss a token | `VIOLATION`, `EG009` | 1 |
| A17 | `validateCheckpoint` with an expired document reference at resume time | `VIOLATION`, `EG009` | 1 |
| A18 | Resource already expired at evaluation | `VIOLATION`, `EG001` | 1 |
| A19 | `AT_CONSUMPTION` without `consumptionAt`; `expiresAt` before `createdAt` | `EG010` | 1 |
| A20 | Scheduled job at +2h using credentials created at t0 with 1h TTL | `VIOLATION` | 1 |
| A21 | Graph larger than limits; metadata with `__proto__`, tokens, signed URLs | Rejected / sanitized; no secret in output | 1 |
| A22 | CLI `check` exit codes 0/1/2/3, `--format json`, `--fail-on-unknown` | as specified | 2 |
| A23 | SDK lifecycle, events, refresh callback followed by revalidation | as specified | 3 |
| A24 | MCP tools invoked by a local stdio client; sessions isolated | as specified | 4 |
| A25 | Agent examples A–D run without any paid provider | as specified | 4 |
