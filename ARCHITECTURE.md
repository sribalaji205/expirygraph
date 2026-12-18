# ExpiryGraph architecture

ExpiryGraph answers one question deterministically:

> Given what we know about each resource's lifetime and each operation's
> timing, can any operation need a resource after that resource has expired?

It answers with one of three verdicts, and every answer carries the evidence,
the assumptions it relied on and a suggested remediation.

| Verdict     | Meaning |
|-------------|---------|
| `VALID`     | Every declared constraint is satisfied under the model's assumptions. |
| `VIOLATION` | A modelled constraint is violated: some required instant is at or after an effective expiry. |
| `UNKNOWN`   | The evidence is insufficient (unknown expiry, unbounded duration, missing reference). Missing information is never treated as safe. |

`VALID` is a statement about time only. It does not prove authentication,
authorization, that a resource exists, or that a downstream call will succeed.

---

## 1. Design principles

- **Deterministic.** Same input and same clock reading give byte-identical output.
  No randomness, no wall-clock reads inside the engine (the clock is injected).
- **Local-first, no hidden I/O.** The core never touches the network, the file
  system or environment variables.
- **Framework-independent core.** `@expirygraph/core` depends only on `zod`.
  CLI, SDK, MCP server and adapters are separate packages that depend on core,
  never the other way round.
- **Explicit uncertainty.** Every place the engine cannot compute a bound
  produces `UNKNOWN`, with the reason.
- **Conservative.** When a choice has to be made (default dependency relation,
  retry timing, conditional branches), the engine picks the interpretation that
  cannot hide a failure, and records it as an assumption.
- **Explainable.** Findings carry the dependency path, the relevant instants, the
  lifetime available, the lifetime required and the deficit.

---

## 2. Domain model

All instants are stored internally as integer epoch milliseconds and all
durations as integer milliseconds. External inputs accept ISO-8601 timestamps
(with an explicit `Z` or offset) and duration strings (`"30m"`, `"1h30m"`,
`"250ms"`, `"PT30M"`). Unbounded values are represented as
`Number.POSITIVE_INFINITY` internally and as `null` plus an `unbounded` flag in
JSON output.

### 2.1 Resource

| Field | Meaning |
|---|---|
| `id` | Stable identifier, `^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$`. |
| `type` | Free-form type tag (`aws-sts`, `s3-presigned-url`, `jwt`, `redis-key`, …). |
| `createdAt` | Instant the resource was issued. Absolute or an offset from workflow start. |
| `expiresAt` | Absolute expiry instant, when known. |
| `ttl` | Lifetime relative to `createdAt`. |
| `expiration` | `ABSOLUTE`, `TTL`, `NEVER` or `UNKNOWN` (inferred when omitted). |
| `dependencies` | Other resources this one relies on, each with a **relation** (below). |
| `refresh` | Refresh capability metadata (`refreshable`, `maxRefreshes`, `lifetimeAfterRefresh`). Metadata only: the core never refreshes anything. |
| `provenance` | Where the facts came from: `explicit`, `adapter`, `inferred`, plus an optional detail. |
| `metadata` | Optional *safe* metadata (scalars only, sanitized; see §8). |

**Own expiry.** `ABSOLUTE` uses `expiresAt`; `TTL` uses `createdAt + ttl`
(if `createdAt` is absent it defaults to the workflow start, recorded as an
assumption); `NEVER` is infinite; `UNKNOWN` has no value. When both `expiresAt`
and `ttl` are given and disagree, the earlier instant is used and an `EG010`
warning is raised.

### 2.2 Dependency relations (effective expiry)

ExpiryGraph does **not** apply `min()` to every dependency. Each edge carries a
relation:

| Relation | Effect on effective expiry | Example |
|---|---|---|
| `BOUNDED_BY` *(default)* | `effective = min(own, dependency.effective)` | An S3 presigned URL stops working when the temporary credentials that signed it expire. |
| `REQUIRED_AT_ISSUE` | No bound afterwards; the dependency must have been valid at `createdAt`. If it was not, the resource is invalid from the start. | An access token minted with a refresh token stays valid after the refresh token expires. |
| `INFORMATIONAL` | None; kept for graphs and explanations only. | A cache entry derived from a document. |

The short form `dependencies: [signing-credential]` means `BOUNDED_BY`. This is
the conservative default: an unknown relation can only make the verdict
stricter, never hide a failure. Users who know a dependency does not bound the
resource say so explicitly.

Effective expiry is computed over the resource graph in topological order, so
chains (`url → session → role`) propagate. If any `BOUNDED_BY` dependency has an
unknown effective expiry, the dependent's effective expiry is unknown too. A
cycle in the resource graph is `EG007`; a reference to an undeclared resource is
`EG006`. Both make the affected effective expiries `UNKNOWN`.

### 2.3 Operation

| Field | Meaning |
|---|---|
| `id` | Identifier (same pattern as resources). |
| `kind` | `task` (default), `queue`, `approval`, `schedule`, `checkpoint-resume`. Used for explanations and to attribute delay to queues / approvals. |
| `dependsOn` | Operations that must finish before this one starts. |
| `condition` | Optional branch label. The operation runs only on some paths (§3.4). |
| `earliestStart` / `latestStart` | Optional schedule bounds (absolute or offset from workflow start). |
| `minDuration` / `maxDuration` | Execution bounds for one attempt. A missing `maxDuration` means **unbounded**. |
| `queueDelay` | `{ min?, max }` wait before the first attempt starts. |
| `retry` | `{ maxAttempts, backoff }` bounded retry policy (`backoff` fixed, or `{ initial, multiplier, max }`). |
| `safetyBuffer` | Extra margin the resource must have beyond the required instant. |
| `requiredResources` | `{ id, semantics, consumptionAt?, accessOffsets?, accessInterval? }` per resource. |

### 2.4 Workflow

A workflow is a DAG of operations: `id`, `startAt` (defaults to the clock's
"now"), `operations`, optional `checkpoints` (`{ id, after, maxResumeDelay }`)
and `options` (`clockSkewTolerance`, `defaultSafetyBuffer`). Parallel
operations are operations that share predecessors; joins wait for the latest
predecessor. Execution order is a deterministic topological order (ties broken
by declaration order).

### 2.5 Validation result

A `ValidationReport` holds the overall verdict, the findings, the computed
timeline, the effective resource expiries and the evaluation instant. Each
`Finding` has: `ruleId`, `code`, `severity`, `verdict`, `resourceId`,
`operationId`, `message`, `dependencyPath`, `evidence` (relevant instants,
`availableLifetimeMs`, `requiredLifetimeMs`, `deficitMs`, contributing delays),
`assumptions` and `remediation`.

---

## 3. The temporal constraint engine

### 3.1 Phases

```
input ──zod──▶ normalized model ──▶ structural checks ──▶ effective expiries
                                         (refs, cycles,          │
                                          limits, contracts)     ▼
                       findings ◀── rules ◀── requirement checks ◀── timeline
```

1. **Parse and normalize** (zod; durations and timestamps to ms; ids validated).
2. **Limits** (node count, edges per node, graph depth) before any traversal.
3. **Structural checks**: missing references, cycles (resources and operations),
   contract errors.
4. **Effective expiry** per resource (§2.2).
5. **Timeline**: for every operation, an interval of possible start and end
   instants (§3.2).
6. **Requirement checks**: for every (operation, required resource) pair, the
   latest instant the resource must still be valid (§3.3).
7. **Rules** turn those facts into findings; findings are de-duplicated (§4).

The engine computes facts; rules only classify them. A custom rule sees the same
facts as a built-in one.

### 3.2 Timeline (interval propagation)

Each operation gets `[earliestStart, latestStart]` and `[earliestEnd, latestEnd]`:

```
earliestStart = max(workflowStart, earliestStart?, max(earliestEnd of unconditional deps)) + queueDelay.min
latestStart   = max(workflowStart, latestStart?,   max(latestEnd of all deps), checkpoint resume) + queueDelay.max
earliestEnd   = earliestStart + minDuration
latestEnd     = latestStart + attempts × maxDuration + Σ backoff
```

A missing `maxDuration` (or an unbounded retry count) makes `latestEnd`
infinite; the infinity propagates to every successor and the operations that
caused it are tracked so `EG008` can name them.

### 3.3 Consumption semantics: the required instant

The latest attempt starts at
`lastAttemptStart = latestStart + (attempts − 1) × maxDuration + Σ backoff`.

| Semantics | The resource must be valid at… |
|---|---|
| `START_ONLY` | `lastAttemptStart`. Access established at start may continue after expiry (e.g. a download stream already open). |
| `ENTIRE_EXECUTION` | `latestEnd` (every instant up to the end of the last attempt). |
| `AT_CONSUMPTION` | `lastAttemptStart + consumptionAt`. `consumptionAt` is required and must be ≤ `maxDuration`. |
| `REPEATED_ACCESS` | The last modelled access in the last attempt: `lastAttemptStart + max(accessOffsets)`, or with `accessInterval` the last multiple of the interval that fits in `maxDuration`. |

Only these instants are checked. A resource is **not** assumed to be needed for
the whole workflow.

### 3.4 Conditional paths

An operation with a `condition` may be skipped. It contributes to its
successors' **latest** bounds (if it runs) but not to their **earliest** bounds
(if it is skipped). Findings on a conditional operation carry the assumption
"only when branch `<label>` is taken". This is sound for worst-case expiry checks
without enumerating every path combination.

### 3.5 The constraint, boundaries and clock skew

A resource is valid at instant `t` if and only if `t < effectiveExpiresAt`.
**At the exact expiry instant the resource is already expired.** This matches
JWT `exp` (RFC 7519: must not be accepted "on or after" `exp`) and is the
conservative reading for signed URLs.

The check for each requirement is:

```
requiredInstant + safetyBuffer + clockSkewTolerance  <  effectiveExpiresAt
```

`availableLifetimeMs = effectiveExpiresAt − now`,
`requiredLifetimeMs = requiredInstant + buffer + skew − now`, and
`deficitMs = max(0, requiredLifetimeMs − availableLifetimeMs)`. A deficit of 0 on
a `VIOLATION` means the resource expires exactly at the needed instant.

`clockSkewTolerance` (default 0) and `defaultSafetyBuffer` (default 0) are
workflow options; an operation's own `safetyBuffer` overrides the default.

### 3.6 Clock

The engine reads time only from an injected `Clock` (`{ now(): number }`).
`systemClock` is provided for applications; tests use `fixedClock` /
`ManualClock`. There are no timers and no sleeping anywhere in core.

### 3.7 Complexity

With `R` resources, `D` resource dependency edges, `O` operations, `E`
operation edges and `Q` requirements (operation × resource pairs):

- Parsing and normalization: `O(input size)`.
- Effective expiry: `O(R + D)` (Kahn's algorithm, one pass).
- Cycle detection and reporting: `O(V + E)` per graph.
- Timeline: `O(O + E)` plus `O(attempts)` per operation for backoff sums
  (`maxAttempts` is capped by limits).
- Requirement checks and rules: `O(Q)` for built-in rules.

Total `O(R + D + O + E + Q)` time and memory for the engine phases. No path
enumeration is ever performed (conditional paths use interval bounds, §3.4).

Measured exception: building remediation text looks up each finding's
resource with a linear search (`refreshOr` in `rules/builtin.ts`), which is
`O(F × R)` for `F` findings. With 10 000 resources and 3 844 findings this
step takes most of the run, and validation time grows faster than linearly
(see [benchmarks/RESULTS.md](benchmarks/RESULTS.md)). Indexing resources by id
removes it; it is listed as a known limitation.

---

## 4. Rules

Rules implement:

```ts
interface Rule {
  id: string;                 // "EG002" or a custom id
  code: string;               // "INSUFFICIENT_LIFETIME"
  title: string;
  description: string;
  priority: number;           // lower wins during de-duplication
  evaluate(ctx: RuleContext): FindingDraft[];
}
```

| Rule | Code | Fires when |
|---|---|---|
| EG001 | `RESOURCE_EXPIRED` | A required resource is already expired at evaluation time (or at checkpoint resume). |
| EG002 | `INSUFFICIENT_LIFETIME` | A requirement fails and no more specific cause applies; also `UNKNOWN` when the expiry itself is unknown. |
| EG003 | `DEPENDENCY_EXPIRES_EARLIER` | The resource's own expiry would satisfy the requirement but a `BOUNDED_BY` dependency ends it earlier; or a `REQUIRED_AT_ISSUE` dependency was expired at issue. |
| EG004 | `QUEUE_DELAY_EXCEEDS_LIFETIME` | The requirement would hold without queue delay on the critical path (`queueDelay` plus `queue` operations). |
| EG005 | `RETRY_WINDOW_EXCEEDS_LIFETIME` | The first attempt would satisfy the requirement but a later retry would not. |
| EG006 | `MISSING_RESOURCE_DEPENDENCY` | A reference names an undeclared resource or operation. |
| EG007 | `CIRCULAR_DEPENDENCY` | A cycle exists in the resource graph or the operation graph. |
| EG008 | `UNKNOWN_EXECUTION_DURATION` | A required instant is unbounded because some operation on the path has no `maxDuration` (or unbounded retries). |
| EG009 | `STALE_CHECKPOINT_RESOURCE` | The requirement would hold without a checkpoint's resume delay, or a checkpointed resource is expired at resume. |
| EG010 | `INVALID_RESOURCE_CONTRACT` | A contract is internally inconsistent (expiry before creation, `AT_CONSUMPTION` without `consumptionAt`, offset beyond `maxDuration`, `ttl`/`expiresAt` disagreement). |

**De-duplication.** Every requirement-level finding has the dedupe key
`req:<operation>:<resource>`. When several rules fire for the same key, the one
with the lowest priority number (the most specific root cause) is kept. The
others' facts stay in its evidence, and the suppressed rule ids are listed. The
priority order is EG001, EG010, EG007, EG006, EG009, EG003, EG005, EG004, EG008,
EG002. Structural findings use keys such as `cycle:<ids>` and `missing:<from>:<to>`.

---

## 5. Package boundaries

| Package | Depends on | Responsibility | Status |
|---|---|---|---|
| `@expirygraph/core` | `zod` | Contracts, time utilities, registry, engine, rules, and the resource adapter contract (types and helpers only). No I/O. | Phase 1 (built); adapter contract Phase 3 |
| `expirygraph` (CLI, `packages/cli`) | core, `commander`, `yaml` | `init`, `check`, `graph`, `explain`, `simulate`, `mcp`. Exit codes 0/1/2/3. Config loading and input limits. See [docs/cli.md](docs/cli.md). | Phase 2 (built) |
| `@expirygraph/sdk` | core | `ExpiryGraph`: runtime registry, typed events, cached verdicts with time boundaries, bounded refresh callbacks, adapter registration, checkpoint validation, generic explicit-expiry adapter. See [docs/sdk.md](docs/sdk.md). | Phase 3 (built) |
| `@expirygraph/adapter-aws` / `-jwt` / `-redis` | core | Metadata extraction only (presigned URLs and STS credentials; JWT claims, decoded not verified; Redis PTTL through a supplied client). No secrets stored, no network. See [docs/adapters.md](docs/adapters.md). | Phase 3 (built) |
| `@expirygraph/mcp-server` | sdk, core, `@modelcontextprotocol/sdk`, `zod` | Nine stdio MCP tools over one in-memory `ExpiryGraph` per process; schema-validated inputs, secret refusal, session/graph/request-size limits, stable error codes, stderr-only diagnostics, no refresh tools. The CLI's `mcp` command loads it lazily (optional peer dependency). See [docs/mcp.md](docs/mcp.md). | Phase 4 (built) |
| `@expirygraph/analyzer-typescript` | core, `typescript@6.0.3` (parser only) | Narrow source-pattern discovery: presigned URL, JWT, Redis TTL, queue delay and workflow timeout call shapes, one file at a time, without type information. Facts carry `file:line:column` and certainty (`explicit` literal, `inferred` constant or library default); runtime values become `UNKNOWN` limitations. Emits core resource inputs and operation hints. The CLI's `analyze` command loads it lazily (optional peer dependency). See [docs/analyzer.md](docs/analyzer.md). | Phase 5 (built) |

Packages are created only when they have real code.

---

## 6. Threat model (sketch)

**Trust boundaries.** Configuration files, SDK inputs and MCP tool arguments are
untrusted. The engine trusts only its own normalized model.

**Assets.** Credentials, signed URLs and tokens must never be stored, logged or
reported. ExpiryGraph needs only lifetimes.

**Threats and controls.**

| Threat | Control |
|---|---|
| Oversized or deeply nested graphs (CPU / memory exhaustion) | Limits on nodes, edges per node and graph depth, checked before traversal; iterative (non-recursive) algorithms. |
| Prototype pollution through ids or metadata keys | Ids restricted by pattern; metadata keys pattern-checked with `__proto__`, `constructor` and `prototype` refused; all lookups use `Map`; metadata built on null-prototype objects. |
| Secrets in metadata or ids | `sanitizeMetadata` drops sensitive keys (`token`, `secret`, `password`, `signature`, `credential`, `authorization`, …) and redacts values that look like JWTs or signed URLs. |
| Code execution | No `eval`, no dynamic `import` of user input, no shell. |
| Misleading `VALID` | Missing information yields `UNKNOWN`; `VALID` is documented as temporal only. |
| Clock manipulation | The clock is injected by the host application; the engine reports the instant it used. |

---

## 7. Limitations

- The model is only as good as the declared bounds. If `maxDuration` is wrong,
  so is the verdict.
- Retry timing is worst case (each failed attempt is assumed to run for
  `maxDuration`); this can be pessimistic.
- Conditional branches use interval bounds, not path-exact analysis. A
  combination that can never happen in practice can still widen a bound.
- Sliding expiry (TTL reset on access, e.g. Redis `GETEX`) and refresh-on-use
  are not modelled yet; such resources should be declared conservatively.
- Expiry is checked at modelled instants only. Unmodelled accesses are not
  seen.
- Calendar units (months, years) are rejected in durations because their length
  varies.

## 8. Secure defaults

- `clockSkewTolerance` and `safetyBuffer` default to 0 so results match the
  declared numbers exactly; production configurations should set both.
- The default dependency relation is the strict `BOUNDED_BY`.
- Default limits: 50 000 resources, 50 000 operations, 1 000 dependencies per
  node, graph depth 10 000, 100 retry attempts.
