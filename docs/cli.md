# CLI reference

The `expirygraph` command checks a workflow or checkpoint configuration and
reports operations that may need a resource after it has expired. It runs
locally, reads only the file you give it, and makes no network requests.

Status: v0.2, built from source. Not published to npm yet.

```sh
bun install && bun run build
node packages/cli/dist/bin.js --help
```

Requires Node.js 22.12 or newer (Commander 15's minimum).

## Commands

| Command | What it does |
|---|---|
| `expirygraph init [file] [--force]` | Writes an example configuration (default `expirygraph.yaml`). Refuses to overwrite an existing file unless `--force` is given. The example is the signed-URL case and is unsafe on purpose. |
| `expirygraph check <file> [--format text\|json] [--fail-on-unknown\|--no-fail-on-unknown] [--now <iso>]` | Validates the configuration and prints a report. |
| `expirygraph graph <file> --format mermaid [--now <iso>]` | Prints a Mermaid flowchart: resources and their dependency relations, operations and their ordering, which operation requires which resource under which semantics. Nodes named in VIOLATION findings get a red border, UNKNOWN an amber dashed one, undefined references a grey dashed one. Workflow files only. |
| `expirygraph explain [rule] [--format text\|json]` | Describes a rule by id (`EG003`) or code (`DEPENDENCY_EXPIRES_EARLIER`, case-insensitive). Without an argument, lists all rules. |
| `expirygraph simulate <file> [--format text\|json] [--now <iso>]` | Shows the modelled timeline: each operation's earliest/latest start and latest end, each resource's own and effective expiry, and where each requirement lands with its margin. For checkpoint files, requirements are not listed (run `check`). |
| `expirygraph mcp [--now <iso>]` | Serves the MCP tools over stdio for AI agents until the client disconnects (exit 0). The server lives in the optional `@expirygraph/mcp-server` package and is loaded only for this command; without it, prints an install hint and exits 2. See [mcp.md](mcp.md). |
| `expirygraph analyze <paths...> [--format text\|json\|yaml] [--out <file>] [--force]` | Extracts the lifetimes, queue delays and timeouts that TypeScript/JavaScript sources state (recognised patterns only), with `UNKNOWN` limitations for runtime values and a partial configuration of resource contracts. Paths are files or directories, relative to the current directory. `--out` writes the output to a file (refuses to overwrite without `--force`). Exits 0 when the analysis ran, 2 on errors. The analyzer lives in the optional `@expirygraph/analyzer-typescript` package and is loaded only for this command; without it, prints an install hint and exits 2. See [analyzer.md](analyzer.md). |

Global options: `-v, --version`, `-h, --help`, `--no-color`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Validation passed (`VALID`), or `UNKNOWN` with `--no-fail-on-unknown`. Also `init`, `graph`, `explain`, `simulate`, `analyze` and help/version on success. |
| 1 | At least one confirmed violation (`VIOLATION`). |
| 2 | Invalid input or execution error: unreadable file, parse error, schema error (with the path to the field), limit exceeded, unknown command or option, unknown rule, `mcp` without the server package, `analyze` without the analyzer package or with an existing `--out` file. |
| 3 | Inconclusive (`UNKNOWN`): some requirement could not be decided, for example a resource without a declared expiry or an operation without a duration bound. |

`UNKNOWN` fails the run by default (exit 3), because missing information is
never treated as safe. Pass `--no-fail-on-unknown` to let a CI job pass on
`UNKNOWN` while still failing on `VIOLATION`.

## Reproducible output

Configurations without `workflow.startAt` start at the evaluation time, which
defaults to the current time. Pass `--now 2026-01-01T00:00:00Z` (any ISO-8601
instant) to get identical output on every run. Checkpoint files use their own
`resumeAt` as the start.

## Colour

Colour is used only when stdout is a terminal. It is turned off by
`--no-color`, by `NO_COLOR` set to a non-empty value (see no-color.org), and by
`TERM=dumb`. The JSON output never contains colour codes.

## Configuration files

YAML (`.yaml`, `.yml`) and JSON (`.json`) are supported. Other extensions are
detected from the first character (`{` or `[` means JSON). The schema is the
one in [ARCHITECTURE.md](../ARCHITECTURE.md#2-domain-model); unknown fields are
errors, so a misspelled `maxDuraton` is reported instead of being ignored.

A file is either a **workflow** file:

```yaml
version: 1
options:              # optional
  defaultSafetyBuffer: 5m
  clockSkewTolerance: 30s
resources: [...]
workflow:
  id: video-processing
  startAt: "2026-01-01T00:00:00Z"   # optional; defaults to --now
  operations: [...]
  checkpoints: [...]                # optional
```

or a **checkpoint** file (only `version`, `checkpoint` and `resumeAt` are
allowed at the top level):

```yaml
version: 1
resumeAt: "2026-01-01T03:00:00Z"    # optional; defaults to --now
checkpoint:
  id: research-agent
  capturedAt: "2026-01-01T00:00:00Z"
  resources: [...]
  remaining:
    operations: [...]
```

### Input safety

- The file size is checked before reading: at most 1 MiB.
- At most 64 levels of nesting and 250 000 values.
- YAML: exactly one document; core schema only; unknown tags (such as
  `!!js/function`) are rejected; duplicate keys are rejected; alias expansion is
  capped at 100, which stops "billion laughs" documents.
- The keys `__proto__`, `constructor` and `prototype` are rejected anywhere.
- After parsing, the core engine applies its own limits (resources,
  operations, fan-out, graph depth, retries).
- Error messages show the path to the problem (for example
  `resources.report-file.ttl`). Parser messages are cut to their first line,
  and anything that looks like a token, AWS key or signed URL is replaced by
  `[REDACTED]`, in errors and in every report.
- Reports show only the file name, never its directory.

## JSON report (`check --format json`)

`schemaVersion` is `1`. A field may be added in a later version without
changing it; removing or changing a field will increase it.

| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | `1` | |
| `tool` | `{ name: "expirygraph", version }` | |
| `input` | `{ file, format: "yaml" \| "json", kind: "workflow" \| "checkpoint" }` | `file` is the base name only. |
| `verdict` | `"VALID" \| "VIOLATION" \| "UNKNOWN"` | |
| `exitCode` | `0 \| 1 \| 3` | The exit code this run returns. |
| `failOnUnknown` | `boolean` | |
| `workflowId` | `string` | For a checkpoint file, the checkpoint id. |
| `evaluatedAt`, `workflowStartAt` | ISO-8601 | |
| `summary` | `{ violations, unknowns, notes, requirementsChecked }` | |
| `findings[]` | object | `ruleId`, `code`, `severity`, `verdict`, `resourceId?`, `operationId?`, `workflowId?`, `message`, `dependencyPath[]`, `evidence`, `assumptions[]`, `remediation { action, description }`. Evidence instants are ISO strings, durations are milliseconds (`availableLifetimeMs`, `requiredLifetimeMs`, `deficitMs`, …). |
| `executionOrder[]` | operation ids | Dependency order. |
| `timeline[]` | object | Per operation: `earliestStart`, `latestStart`, `latestEnd`, `latestEndUnbounded`, `attempts`, `blocked`. |
| `resources[]` | object | Per resource: `status` (`known`, `never`, `unknown`), `ownExpiresAt`, `effectiveExpiresAt`, `boundBy[]`. |

`simulate --format json` returns `{ schemaVersion: 1, kind: "simulation",
workflowId, workflowStartAt, executionOrder, timeline, resources,
requirements[] }`, where each requirement has `operationId`, `resourceId`,
`semantics`, `neededUntil`, `neededUntilUnbounded`, `expiresAt`, `marginMs` and
`status`.

## Examples

Captured from real runs of the built CLI (`NO_COLOR=1`, Node 24.22.3):

```text
$ expirygraph check examples/signed-url-worker/unsafe.yaml --now 2026-01-01T00:00:00Z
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

```text
$ expirygraph simulate examples/signed-url-worker/unsafe.yaml --now 2026-01-01T00:00:00Z
ExpiryGraph simulation video-processing
  times are offsets from the workflow start 2026-01-01T00:00:00.000Z

Operations (execution order)
  operation   earliest start  latest start  latest end  attempts
  queue-wait  +0ms            +0ms          +25m        1
  preprocess  +0ms            +25m          +40m        1
  download    +0ms            +40m          +50m        1

Resources
  resource            status  own expiry  effective expiry  bounded by
  signing-credential  known   +30m        +30m              -
  input-video         known   +1h         +30m              signing-credential

Requirements
  operation  resource     semantics   needed until  expires  margin  status
  download   input-video  START_ONLY  +40m          +30m     -10m    violated
```

```text
$ expirygraph graph examples/signed-url-worker/unsafe.yaml --format mermaid
flowchart LR
  subgraph resources ["Resources"]
    r0["signing-credential<br/>aws-sts · ttl 30m"]
    r1["input-video<br/>s3-presigned-url · ttl 1h"]
  end
  subgraph workflow ["Workflow: video-processing"]
    o0["queue-wait<br/>queue · max 25m"]
    o1["preprocess<br/>task · max 15m"]
    o2["download<br/>task · max 10m"]
  end
  r0 -->|BOUNDED_BY| r1
  o0 --> o1
  o1 --> o2
  r1 -.->|START_ONLY| o2
  classDef violation stroke:#d1242f,stroke-width:3px
  classDef unknown stroke:#bf8700,stroke-width:3px,stroke-dasharray:4 3
  classDef missing stroke:#6e7781,stroke-dasharray:2 2
  class r1,o2 violation
```

More in [examples/](../examples/).

## Use in CI

```sh
node packages/cli/dist/bin.js check workflows/video.yaml --format json > expirygraph-report.json
```

The step fails on exit 1 (violation) and 3 (unknown), and on 2 (bad input).
Add `--no-fail-on-unknown` to fail only on confirmed violations.

## Limitations

- `graph` supports workflow files only; `simulate` lists requirements only for
  workflow files.
- No watch mode, no config discovery (`check` needs a file argument), and no
  multi-file workflows yet.
- The report is only as accurate as the lifetimes and bounds in the file;
  `VALID` does not prove authentication, authorization, resource existence or
  downstream success.
