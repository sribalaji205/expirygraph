# ExpiryGraph

> Detect expired resources, incompatible lifetimes, and unsafe execution windows
> across distributed systems and AI agent workflows — before they fail.

[![CI](https://github.com/sribalaji205/expirygraph/actions/workflows/ci.yml/badge.svg)](https://github.com/sribalaji205/expirygraph/actions/workflows/ci.yml)

**Website:** [sribalaji205.github.io/expirygraph](https://sribalaji205.github.io/expirygraph/) ·
**Docs:** [sribalaji205.github.io/expirygraph/docs](https://sribalaji205.github.io/expirygraph/docs/)
([getting started](https://sribalaji205.github.io/expirygraph/docs/getting-started))

ExpiryGraph is an open-source temporal reliability engine. Given what you know
about each resource's lifetime (signed URLs, temporary credentials, tokens,
cache entries, temporary files) and each operation's timing (queues, retries,
approvals, checkpoints), it tells you deterministically whether any operation
may need a resource **after that resource has expired**.

It runs locally, needs no LLM, API key, cloud account or database, and makes no
network requests.

> **Status: core engine, CLI, runtime SDK, adapters, MCP server and TypeScript
> source analyzer, built from source (v0.1–v0.5).** Nothing is published to npm
> yet; v1.0 is planned (see [Roadmap](#roadmap)).

---

## The problem

Expiry bugs are timing bugs, so they rarely show up in tests:

- A presigned S3 URL is created when a job is enqueued, and the job waits in
  the queue longer than the URL lives.
- A presigned URL is valid for 7 days, but it was signed with STS credentials
  that expire in 1 hour, so it dies after 1 hour.
- An AI agent resumes from a checkpoint the next morning, holding a document
  link that expired overnight.
- A human approval step takes two days; the report link it needs lives one day.
- Retry #3 happens after the token that retry #1 used has expired.
- A nightly job runs at 02:00 with credentials minted at 23:00 with a 1-hour TTL.
- A step has no timeout, so nobody can say whether a later step still has a
  valid token.

ExpiryGraph models these explicitly and reports each one with evidence.

## What makes ExpiryGraph different

ExpiryGraph is not the first tool to reason about expiry; token libraries,
credential managers and workflow engines all handle parts of it. Its specific
technical choices are:

- **Dependency-aware effective expiry with typed relations.** A signed URL
  `BOUNDED_BY` its signing credentials dies when they do; an access token whose
  refresh token was only `REQUIRED_AT_ISSUE` does not. ExpiryGraph never
  applies a blind `min()` to every dependency.
- **Consumption semantics.** `START_ONLY`, `ENTIRE_EXECUTION`, `AT_CONSUMPTION`
  and `REPEATED_ACCESS` decide *which instant* must be covered, so an open
  download stream is not flagged just because its URL expires mid-transfer.
- **Three verdicts.** `VALID`, `VIOLATION`, `UNKNOWN`. Missing information
  (no expiry, no timeout, an undeclared dependency) is `UNKNOWN`, never "safe".
- **Interval timing over the workflow graph.** Queue delays, bounded retries,
  parallel joins, conditional branches, checkpoint resume delays, safety
  buffers and clock skew, in one O(V + E) pass with cycle detection.
- **Explainable, de-duplicated findings.** Each finding has the dependency
  path, the instants, the available and required lifetime, the deficit, the
  assumptions used and a remediation. When several rules describe the same
  failure, only the most specific root cause is reported.
- **Deterministic and local.** Injected clock, no timers, no I/O in the core.

## Quick start (from source)

Requirements: [Bun](https://bun.sh) 1.4 or newer; Node.js 20 or newer for the
core library, 22.12 or newer for the CLI.

```sh
git clone <this repository> expirygraph
cd expirygraph
bun install
bun run verify     # typecheck, lint, tests, license check
bun run build      # builds packages/core/dist and packages/cli/dist
```

### With the CLI

```sh
node packages/cli/dist/bin.js check examples/signed-url-worker/unsafe.yaml --now 2026-01-01T00:00:00Z
```

Output, captured from a real run (`NO_COLOR=1`); the command exits 1:

```text
ExpiryGraph workflow video-processing
  file unsafe.yaml · evaluated 2026-01-01T00:00:00.000Z · starts 2026-01-01T00:00:00.000Z

VIOLATION Violations (1)
  EG003 DEPENDENCY_EXPIRES_EARLIER [error]
    resource input-video · operation download
    Operation "download" needs "input-video" at +40m (START_ONLY: when its latest attempt starts), but "input-video" is valid only until +30m, because it is bounded by "signing-credential" (path input-video → signing-credential); its own expiry at +1h would have been enough. Lifetime deficit: 10m.
    needed until +40m · expires +30m · bounded by signing-credential
    available 30m · required 40m · deficit 10m
    path: input-video -> signing-credential
    assumes: "input-video" has no createdAt; it is assumed to be issued at the workflow start.
    assumes: "signing-credential" has no createdAt; it is assumed to be issued at the workflow start.
    fix (EXTEND_DEPENDENCY_LIFETIME): Extend the lifetime of "signing-credential" (or sign "input-video" with longer-lived credentials), or refresh "signing-credential" and reissue "input-video" before "download".
    also matched: EG002, EG004

Result: VIOLATION · 1 violation(s), 0 unknown, 1 requirement(s) checked · exit 1
```

Raise `signing-credential`'s `ttl` above 40m (see
[`safe.yaml`](examples/signed-url-worker/safe.yaml)) and the result is `VALID`
with exit 0. More scenarios in [examples/](examples/).

### With the library

```ts
import { fixedClock, validateWorkflow } from "@expirygraph/core";

const report = validateWorkflow(
  {
    version: 1,
    resources: [
      { id: "signing-credential", type: "aws-sts", ttl: "30m" },
      { id: "input-video", type: "s3-presigned-url", ttl: "60m", dependencies: ["signing-credential"] },
    ],
    workflow: {
      id: "video-processing",
      operations: [
        { id: "queue-wait", maxDuration: "25m" },
        { id: "preprocess", dependsOn: ["queue-wait"], maxDuration: "15m" },
        {
          id: "download",
          dependsOn: ["preprocess"],
          maxDuration: "10m",
          requiredResources: [{ id: "input-video", semantics: "START_ONLY" }],
        },
      ],
    },
  },
  { clock: fixedClock(Date.parse("2026-01-01T00:00:00Z")) },
);
```

Output, captured from `node scripts/smoke-dist.mjs` (which runs this exact
example against the built package):

```json
{
  "verdict": "VIOLATION",
  "summary": { "violations": 1, "unknowns": 0, "notes": 0, "requirementsChecked": 1 },
  "findings": [
    {
      "ruleId": "EG003",
      "code": "DEPENDENCY_EXPIRES_EARLIER",
      "severity": "error",
      "verdict": "VIOLATION",
      "resourceId": "input-video",
      "operationId": "download",
      "message": "Operation \"download\" needs \"input-video\" at +40m (START_ONLY: when its latest attempt starts), but \"input-video\" is valid only until +30m, because it is bounded by \"signing-credential\" (path input-video → signing-credential); its own expiry at +1h would have been enough. Lifetime deficit: 10m.",
      "dependencyPath": ["input-video", "signing-credential"],
      "evidence": {
        "requiredAt": "2026-01-01T00:40:00.000Z",
        "effectiveExpiresAt": "2026-01-01T00:30:00.000Z",
        "ownExpiresAt": "2026-01-01T01:00:00.000Z",
        "availableLifetimeMs": 1800000,
        "requiredLifetimeMs": 2400000,
        "deficitMs": 600000,
        "operationPath": ["queue-wait", "preprocess", "download"],
        "suppressedRules": ["EG002"]
      },
      "remediation": { "action": "EXTEND_DEPENDENCY_LIFETIME", "description": "Extend the lifetime of \"signing-credential\" (or sign \"input-video\" with longer-lived credentials), or refresh \"signing-credential\" and reissue \"input-video\" before \"download\"." }
    }
  ]
}
```

(Some evidence fields and the assumption list are trimmed here for length.)
Raise the credential TTL to `90m` and the verdict becomes `VALID`.

## CLI (v0.2)

| Command | Purpose |
|---|---|
| `expirygraph init [file]` | Write an example configuration (refuses to overwrite without `--force`). |
| `expirygraph check <file> [--format json] [--no-fail-on-unknown] [--now <iso>]` | Validate a workflow or checkpoint file. |
| `expirygraph graph <file> --format mermaid` | Mermaid diagram of resources, operations and requirements, violations highlighted. |
| `expirygraph explain [rule]` | Describe a rule (`EG003` or `DEPENDENCY_EXPIRES_EARLIER`), or list all. |
| `expirygraph simulate <file>` | Timeline: operation windows, resource expiries, where each requirement lands. |
| `expirygraph mcp` | Serve the MCP tools over stdio (needs `@expirygraph/mcp-server`; see below). |
| `expirygraph analyze <paths...> [--format text\|json\|yaml] [--out file]` | Extract lifetimes from TypeScript/JavaScript sources (needs `@expirygraph/analyzer-typescript`; see below). |

Exit codes: **0** passed · **1** confirmed violations · **2** invalid input or
error · **3** inconclusive (`UNKNOWN`). `UNKNOWN` fails by default because
missing information is never treated as safe; `--no-fail-on-unknown` lets CI
pass on it. YAML and JSON are supported, colour follows the terminal and
`NO_COLOR`, and `--now` makes output reproducible. JSON report schema, input
limits and more: [docs/cli.md](docs/cli.md).

## Runtime SDK (v0.3)

```ts
import { ExpiryGraph } from "@expirygraph/sdk";

const graph = new ExpiryGraph();
graph.registerResource({ id: "signing-credential", type: "aws-sts", ttl: "30m" });
graph.registerResource({ id: "input-video", type: "s3-presigned-url", ttl: "60m", dependencies: ["signing-credential"] });

const { report } = graph.validateOperation(
  { id: "download", maxDuration: "5m", requiredResources: [{ id: "input-video", semantics: "START_ONLY" }] },
  { startAt: Date.now() + 40 * 60_000 },
);
// report.verdict === "VIOLATION" (EG003: bounded by the 30-minute credential)
```

- Consumption semantics are required on every requirement; there is no default.
- Results are cached until a relevant resource changes or the clock reaches the
  next instant at which the verdict could change (`validUntil`).
- Typed, synchronous events; custom rules; checkpoint validation.
- Refresh only through callbacks you register (bounded attempts, timeout),
  always followed by revalidation. Nothing refreshes by default and the SDK
  makes no network requests. Refreshing a credential does not rescue a URL
  signed with the old one.
- Metadata only: secret-looking ids are refused and metadata is sanitized.

Guide: [docs/sdk.md](docs/sdk.md). Runnable example:
[examples/sdk-worker](examples/sdk-worker).

## Adapters (v0.3)

| Package | Reads | Never keeps |
|---|---|---|
| `@expirygraph/sdk` `explicitExpiryAdapter` | `expiresAt` / `ttl` you state | — |
| `@expirygraph/adapter-aws` | S3 presigned URLs (SigV4 `X-Amz-Date` + `X-Amz-Expires`, SigV2 `Expires`), STS `Expiration` | URL, host, object key, signature, access keys, session token |
| `@expirygraph/adapter-jwt` | `exp`, `iat`, `nbf` (decoded, **not verified** unless you pass a verifier) | the token |
| `@expirygraph/adapter-redis` | `PTTL` through a client you supply | the key |

Adapters return `UNKNOWN` when metadata cannot be obtained or trusted (a URL
signed with temporary credentials but no linked credential, a JWT without
`exp`, a missing Redis key). Details: [docs/adapters.md](docs/adapters.md).

## MCP server (v0.4)

A local stdio [MCP](https://modelcontextprotocol.io) server, built on the
official MCP TypeScript SDK, so agents can check lifetimes before they act.

```json
{
  "mcpServers": {
    "expirygraph": {
      "command": "node",
      "args": ["/absolute/path/to/expirygraph/packages/mcp-server/dist/bin.js"]
    }
  }
}
```

Tools: `register_resource`, `update_resource`, `list_resources`,
`check_resource`, `validate_operation`, `validate_workflow`,
`validate_checkpoint`, `recommend_refresh`, `explain_violation`. Results are
structured (`verdict`, `resourceId`, `availableLifetimeMs`,
`requiredLifetimeMs`, `deficitMs`, `recommendation`, findings); errors carry
stable codes (`INVALID_INPUT`, `SECRET_REFUSED`, `LIMIT_EXCEEDED`, `NOT_FOUND`,
`INTERNAL_ERROR`).

- One in-memory graph per process, with resource, graph and request-size
  limits.
- Lifetime metadata only: tokens, keys, signed URLs and URLs with query strings
  are refused and never echoed.
- No command execution, no network, and no refresh or rotation:
  `recommend_refresh` only recommends.
- Diagnostics on stderr only, without request data.

Reference, Claude Code setup and limits: [docs/mcp.md](docs/mcp.md). Agent
scenarios A–D (A over MCP stdio): [examples/agents](examples/agents).

## Source analyzer (v0.5)

`expirygraph analyze` reads TypeScript and JavaScript files without running
them and extracts the lifetimes the source states: S3 presigned URL
`expiresIn`, JWT expiry (jsonwebtoken, jose), Redis TTLs, BullMQ and SQS queue
delays, Temporal and Step Functions timeouts.

```sh
node packages/cli/dist/bin.js analyze src/ --format yaml
```

Each fact has `file:line:column` and a certainty: `explicit` for a literal in
the call, `inferred` for a same-file constant or a documented library default.
Values only known at runtime are listed as `UNKNOWN` limitations, never
guessed. The output includes resource contracts that the core schema accepts,
and links resources passed into queued jobs (a URL that lives 10 minutes handed
to a job delayed 30 minutes).

It is a pattern matcher for a short list of call shapes, one file at a time,
without type information; it does not claim to understand the whole program.
The analyzer is an optional package loaded only by `analyze`, so the other
commands never load TypeScript. Patterns and limits:
[docs/analyzer.md](docs/analyzer.md).

## Benchmarks

Seeded models, core `validateWorkflow` and the SDK (median of 30 / 20 / 10
runs, milliseconds):

| Resources | Operations | Core validate | SDK uncached | SDK cached |
|---:|---:|---:|---:|---:|
| 100 | 20 | 2.01 | 1.78 | 0.14 |
| 1 000 | 200 | 24.10 | 23.26 | 0.95 |
| 10 000 | 2 000 | 252.33 | 270.15 | 19.58 |

Measured on an AMD Ryzen 5 7520U, Linux x64, Node.js v24.22.3, in a container
limited to 2 CPUs and 2 GiB, on a host running other workloads (runs vary by up
to about 1.8×). Method, p95, environment and the before/after comparison for
the remediation-lookup fix: [benchmarks/RESULTS.md](benchmarks/RESULTS.md).

## Core API (v0.1)

| Function / class | Purpose |
|---|---|
| `validateWorkflow(input, { clock, limits, rules, extraRules })` | Validate resources + workflow. Throws `InputValidationError` / `LimitExceededError` on bad input; everything else is a finding. |
| `validateOperation(operation, resources, options)` | Validate a single operation. |
| `validateCheckpoint(checkpoint, { resumeAt })` | Check captured resources (and remaining steps) at resume time. |
| `ResourceRegistry` | In-memory lifetime metadata: `register`, `update`, `remove`, `list`, `remainingLifetime`, `validateWorkflow`. Cached effective expiries, no timers. |
| `parseDuration`, `parseTimestamp`, `fixedClock`, `ManualClock`, `systemClock` | Time utilities. |
| `Rule`, `BUILTIN_RULES`, `RULE_CATALOG`, `findRule` | Pluggable rules and their metadata. |
| `sanitizeMetadata`, `redactText`, `looksSecret` | Secret-safe metadata handling. |
| `ResourceAdapter`, `AdapterResult`, `adapterSuccess`, `adapterUnknown` | Adapter contract (types and helpers only). |

## Resource expiration semantics

| Concept | Values |
|---|---|
| Own expiry (`expiration`) | `ABSOLUTE` (`expiresAt`), `TTL` (`createdAt + ttl`), `NEVER`, `UNKNOWN` |
| Dependency relation | `BOUNDED_BY` (default, strict), `REQUIRED_AT_ISSUE`, `INFORMATIONAL` |
| Consumption semantics | `START_ONLY`, `ENTIRE_EXECUTION` (default when omitted, conservative), `AT_CONSUMPTION` (`consumptionAt`), `REPEATED_ACCESS` (`accessOffsets` / `accessInterval`) |
| Boundary rule | A resource is valid at `t` iff `t < expiresAt`. Needed exactly at expiry is a violation. |
| Margins | `options.clockSkewTolerance`, `options.defaultSafetyBuffer`, per-operation `safetyBuffer` |

Durations accept `"250ms"`, `"30m"`, `"1h30m"`, `"2d"`, ISO-8601 `"PT30M"`, or
milliseconds. Timestamps accept ISO-8601 with `Z` or an offset, or epoch ms.
Start and creation times can be offsets from the workflow start (`"2h"`).

Full model: [ARCHITECTURE.md](ARCHITECTURE.md).

## Validation rules

| Rule | Code | Meaning |
|---|---|---|
| EG001 | `RESOURCE_EXPIRED` | Already expired at evaluation. |
| EG002 | `INSUFFICIENT_LIFETIME` | Expires before it is needed (or expiry unknown → `UNKNOWN`). |
| EG003 | `DEPENDENCY_EXPIRES_EARLIER` | Own lifetime is enough; a bounding dependency is not. |
| EG004 | `QUEUE_DELAY_EXCEEDS_LIFETIME` | Would hold without the queue delay. |
| EG005 | `RETRY_WINDOW_EXCEEDS_LIFETIME` | First attempt fine; a retry is not. |
| EG006 | `MISSING_RESOURCE_DEPENDENCY` | Reference to something undeclared (`UNKNOWN`). |
| EG007 | `CIRCULAR_DEPENDENCY` | Cycle in resources or operations. |
| EG008 | `UNKNOWN_EXECUTION_DURATION` | Needed instant is unbounded (`UNKNOWN`). |
| EG009 | `STALE_CHECKPOINT_RESOURCE` | Stale after a checkpoint resume. |
| EG010 | `INVALID_RESOURCE_CONTRACT` | Inconsistent contract. |

## Architecture

```
  built (from source)
  CLI (v0.2) ── analyze (lazy) ──► TypeScript analyzer (v0.5) ──┐
      │  └──── mcp (lazy) ──► MCP server (v0.4)                 │
      │                          │ uses                         │
      │                          ▼                              │
      │                 SDK + adapters (v0.3)                   │
      │                          │                              │
      └──────────────────────────┼──────────────────────────────┘
                           ▼
               @expirygraph/core (v0.1)
   zod schemas → limits → structural checks → effective expiry → timeline
                → requirement checks → rules → de-duplicated findings
                  (no I/O, no timers, injected clock, depends on zod only)
```

## Security considerations

- ExpiryGraph needs lifetimes, never secrets. Metadata is sanitized: sensitive
  keys are dropped, and values that look like JWTs, AWS keys or signed URLs are
  redacted.
- All input is validated with strict schemas; unknown fields are rejected.
- Ids are pattern-restricted; reserved keys (`__proto__`, `constructor`,
  `prototype`) are refused; lookups use `Map`.
- Size, fan-out, depth and retry limits are enforced before traversal; all
  graph algorithms are iterative.
- `VALID` is a statement about time only. It does not prove authentication,
  authorization, existence of a resource, or downstream success.

See [SECURITY.md](SECURITY.md) and the threat model in
[ARCHITECTURE.md](ARCHITECTURE.md#6-threat-model-sketch).

## Known limitations

- Verdicts are only as good as the declared bounds.
- Retry timing is worst case; conditional branches use interval bounds, which
  can be pessimistic.
- Sliding TTLs (reset on access) and refresh-on-use are not modelled yet.
- Only modelled access instants are checked.
- The SDK does not cache checkpoint validations; a cached report keeps the
  numbers from its original evaluation.
- JWT `nbf` (not-before) is recorded but not modelled.
- The analyzer recognises only the documented call shapes, one file at a time;
  values from other files or computed at runtime are `UNKNOWN`.
- With thousands of findings, validation time grows faster than linearly (a
  linear resource lookup per finding in the rules; see
  [benchmarks/RESULTS.md](benchmarks/RESULTS.md)).

## Roadmap

| Version | Milestone | Status |
|---|---|---|
| v0.1 | **Temporal validation engine**: resource dependency graphs and deterministic constraints | Done |
| v0.2 | **Developer CLI**: pre-deployment checks and CI reports | Built from source, not released |
| v0.3 | **Runtime SDK**: live validation and resource adapters | Built from source, not released |
| v0.4 | **AI agent MCP server**: resource checks before tool execution and checkpoint restoration | Built from source, not released |
| v0.5 | **Automatic discovery**: extract supported lifetime dependencies from source code | Built from source, not released |
| v1.0 | **Stable open-source release**: validated integrations and documented public APIs | Planned |

Details: [docs/implementation-plan.md](docs/implementation-plan.md) ·
[docs/roadmap.md](docs/roadmap.md) · [docs/acceptance-tests.md](docs/acceptance-tests.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Dependencies must use permissive
licenses (MIT, Apache-2.0, BSD, ISC); `bun run licenses` enforces this. CI
([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs typecheck, lint,
tests, the license check, the build, the smoke tests and a check of every
package's npm tarball contents on every push and pull request to `main`.
Changes to public packages get a changeset (`bun run changeset`); publishing is
manual and needs the maintainer's approval: [docs/releasing.md](docs/releasing.md).

## License

[Apache-2.0](LICENSE)
