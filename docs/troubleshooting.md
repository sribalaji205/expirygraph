# Troubleshooting

The messages below are the exact output of the command-line tool.

## The check exits with code 2

Exit code 2 means the input could not be used. Nothing was validated.

**A misspelled or unknown field.** Configuration objects are strict, so a typo
is reported instead of being ignored (an ignored `maxDuration` would silently
make a step unbounded):

```text
error: invalid configuration
  - workflow.operations.0: Unrecognized key: "maxDuraton"
```

The path names the item: `workflow.operations.0` is the first operation. Field
names are listed in the [CLI reference](cli.md).

**More than one YAML document.** A configuration file holds exactly one
document; anything after a `---` line would otherwise be dropped silently:

```text
error: Configuration must contain one YAML document; found 2.
```

**The file cannot be read.**

```text
error: Cannot read configuration file: /path/to/nope.yaml
```

Other causes of exit code 2: a file over 1 MiB, nesting deeper than 64 levels,
more than 250 000 values, YAML aliases expanding beyond the limit, or the
reserved keys `__proto__`, `constructor` and `prototype`. These limits protect
the tool from hostile input.

## The check exits with code 3 (UNKNOWN)

Exit code 3 means there was not enough information to decide. ExpiryGraph never
treats missing information as safe. The most common cause is a step with no
upper time bound:

```text
UNKNOWN Unknown (not enough information) (1)
  EG008 UNKNOWN_EXECUTION_DURATION [warning]
    resource tok · operation a
    The instant "a" needs "tok" is unbounded because "a" has no upper time bound. "tok" is valid until +2m.
    fix (BOUND_DURATION): Declare maxDuration (and a bounded retry policy) for "a", or add a timeout.
```

Add `maxDuration` to the step (and `maxAttempts` with bounded delays to any
retry policy). If your pipeline should pass while some facts are still
unknown, run the check with `--no-fail-on-unknown`; the findings are still
reported.

Other sources of `UNKNOWN`: a resource without `ttl` or `expiresAt`, a
checkpoint resource with a `ttl` but no issue time, and adapters that cannot
read a lifetime reliably (for example a JWT without `exp`, a missing Redis key,
or a session-signed presigned URL without its signing credential).

## A dependency cycle

```text
VIOLATION Violations (1)
  EG007 CIRCULAR_DEPENDENCY [error]
    resource a
    Circular resource dependency: a → b → a. A resource cannot depend on itself, directly or indirectly.
```

Remove one of the dependencies in the path. Requirements that depend on
resources in the cycle are reported once, under this finding.

## A result I did not expect

- **Check the assumptions.** Every finding lists what was assumed, such as a
  resource issued at the workflow start when it has no `createdAt`. Declare the
  real value to replace the assumption.
- **Check the consumption semantics.** `ENTIRE_EXECUTION` (the default when
  nothing is stated) needs the resource until the step ends; `START_ONLY` only
  when it starts. A download that may finish after its URL expires should be
  `START_ONLY`.
- **Exact boundaries count as expired.** A resource needed at the very instant
  it expires is a violation, as with a JWT's `exp`.
- **Pin the clock.** `--now 2026-01-01T09:00:00Z` makes results reproducible
  when your file uses absolute times.

## The analyzer finds nothing

```text
ExpiryGraph analyze · 1 file(s) scanned · 0 fact(s) · 0 not analysable (UNKNOWN)
```

The analyzer only recognises the call shapes in the
[analyzer reference](analyzer.md), inside a single file, and only when the
function is imported from the named library in that file. Wrappers around those
APIs, values from other files and values computed at run time are not read.
Values it cannot read are listed as `UNKNOWN`, never guessed.

## The MCP server refuses an argument

`SECRET_REFUSED` means an argument looked like a token, key or signed URL, or
sat under a metadata key that names a secret. Send lifetime metadata instead
(`type`, `ttl`, `expiresAt`, `createdAt`); the value itself is never needed.
Other error codes are listed in the [MCP server reference](mcp.md#errors).

## `expirygraph mcp` or `expirygraph analyze` says a package is missing

These commands load optional packages on demand. In the repository both are
built by `bun run build`. When the npm packages are released, install
`@expirygraph/mcp-server` or `@expirygraph/analyzer-typescript` next to
`expirygraph`.

## Node.js version errors

The command-line tool needs Node.js 22.12 or newer; the libraries need
Node.js 20 or newer. Check with `node --version`.
