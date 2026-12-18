# TypeScript source analyzer

`@expirygraph/analyzer-typescript` reads TypeScript and JavaScript files and
extracts the resource lifetimes, queue delays and timeouts that the source
states explicitly. It produces a partial ExpiryGraph configuration (resource
contracts) plus a coverage report. It does not run code, call any service or
use an LLM.

It is a **pattern matcher**, not a program analysis. It recognises a short,
documented list of call shapes, one file at a time, without type information.
Anything it cannot determine is reported as `UNKNOWN`, never guessed.

## Run it

```sh
bun run build
node packages/cli/dist/bin.js analyze src/                 # text report
node packages/cli/dist/bin.js analyze src/ --format yaml   # full report incl. generated config
node packages/cli/dist/bin.js analyze src/ --format json --out facts.json
```

`analyze` is loaded lazily from the optional `@expirygraph/analyzer-typescript`
package, so the other CLI commands never load TypeScript. Without the package,
`analyze` prints an install hint and exits 2. It exits 0 when the analysis ran,
whether or not it found facts or limitations: analysis is not validation. Feed
the generated resources into a configuration with a workflow and run
`expirygraph check` for a verdict.

From code:

```ts
import { analyzePaths, analyzeSources } from "@expirygraph/analyzer-typescript";

const report = analyzePaths(["src"], { root: process.cwd() });
report.facts;          // what the source states, with file:line:column
report.limitations;    // recognised calls whose values are not knowable statically (UNKNOWN)
report.config;         // { version: 1, resources: [...] } — valid core resource inputs
report.operationHints; // queue delays, timeouts, resources passed to queued jobs
```

## Sample output

Real output for `packages/analyzer-typescript/fixtures/presign-worker.ts`
(paths shortened here to `presign-worker.ts`):

```text
ExpiryGraph analyze · 1 file(s) scanned · 5 fact(s) · 2 not analysable (UNKNOWN)

Facts
  presign-worker.ts:11:25  aws-s3-presign      s3-url:…:11  ttl 1h       explicit (literal)
  presign-worker.ts:12:26  aws-s3-presign      s3-url:…:12  ttl 10m      inferred (const)
  presign-worker.ts:13:27  aws-s3-presign      s3-url:…:13  ttl 15m      inferred (library-default)
  presign-worker.ts:16:25  aws-s3-presign      s3-url:…:16  ttl 8d       explicit (literal)
  presign-worker.ts:17:9   queue-bullmq-delay  queue:…:17   delay ≥ 30m  explicit (literal)

Not analysable (UNKNOWN)
  presign-worker.ts:14:25  aws-s3-presign  expiresIn: "ttlFromCaller" is not a same-file constant with a literal value
  presign-worker.ts:15:24  aws-s3-presign  expiresIn may come from a spread object

Resources passed to queued jobs
  queue:…:17  needs s3-url:…:12
```

The 30-minute queue delay carries a URL that lives 10 minutes: adding a
workflow with that queue step and running `expirygraph check` reports it.

## Recognised patterns

| Pattern id | Recognised shape | Value read |
|---|---|---|
| `aws-s3-presign` | `getSignedUrl(client, command, { expiresIn })`, with `getSignedUrl` imported from `@aws-sdk/s3-request-presigner` | `expiresIn` seconds; when omitted, the SDK default of 900 s (`library-default`). Values above the SigV4 maximum (604 800 s) get a note. |
| `jwt-jsonwebtoken` | `sign(payload, key, { expiresIn })` from `jsonwebtoken` (named import, default/namespace member, or `require`) | A number is seconds; a string uses `ms`-style units (`"15m"`, `"2 days"`); a bare number string is milliseconds (noted). |
| `jwt-jose` | `new SignJWT(...)…setExpirationTime(x)` with `SignJWT` from `jose` | A future relative string (`"2h"`, `"+30 minutes"`) is a lifetime; a number is an absolute expiry in epoch seconds. |
| `redis-ttl` | In files that import `redis`, `ioredis` or `@redis/client`: `set(k, v, "EX"\|"PX", n)`, `set(k, v, { EX \| PX })`, `setex`/`setEx`, `psetex`/`pSetEx`, `expire`, `pexpire`/`pExpire` | TTL in seconds or milliseconds. A literal key becomes `redis:<key>`; a computed key gets a call-site id. Writes without a TTL are not facts. |
| `queue-bullmq-delay` | In files that import `bullmq`: `<queue>.add(name, data, { delay })` | `delay` milliseconds as a minimum queue delay. Variables in `data` that hold a recognised resource (`const url = await getSignedUrl(...)`) are linked. |
| `queue-sqs-delay` | `new SendMessageCommand({ DelaySeconds })` from `@aws-sdk/client-sqs` | `DelaySeconds` as a minimum queue delay. |
| `timeout-temporal-activity` | `proxyActivities({ startToCloseTimeout })` from `@temporalio/workflow` | Per-attempt upper bound (string in `ms` units or milliseconds). A missing timeout is a limitation (unbounded). |
| `timeout-step-functions-task` | An object literal with `Type: "Task"` and `TimeoutSeconds` (Amazon States Language in code) | Per-attempt upper bound; the state name becomes the operation id. |

Calls are matched by their import, not by name alone: a local function called
`getSignedUrl`, an object with a `sign` method or a `Map.set` are not matched
(see `fixtures/near-misses.ts`).

## Certainty

Every fact carries `certainty` and `source`:

| `source` | `certainty` | Meaning |
|---|---|---|
| `literal` | `explicit` | Written in the call: `900`, `"15m"`, `60 * 15`. |
| `const` | `inferred` | An identifier resolved to a single same-file `const` with a literal value (names declared more than once in the file are not resolved). |
| `library-default` | `inferred` | The option is omitted and the library's documented default applies (presigned URLs: 900 s). |

Generated resources carry `provenance: { source: "inferred", detail: "analyzer <pattern> at <file>:<line>" }`
and `metadata: { certainty, valueSource }`, so a reviewer can tell extracted
contracts from hand-written ones.

## What becomes UNKNOWN

A recognised call whose value is not a literal or a same-file constant is a
`limitations` entry with `verdict: "UNKNOWN"` and a reason, for example:

- a parameter, a property access, a function call or a template string with
  substitutions (`expiresIn: ttlFromCaller`, `` `${n}m` ``);
- an options object built elsewhere or with a spread (`{ ...extra }`);
- a JWT signed without `expiresIn` (it expires only if the payload sets `exp`);
- a Temporal activity without `startToCloseTimeout`.

No value is ever filled in for these.

## Scope and limitations

- One file at a time: constants imported from other files, values passed
  between files, and wrappers around the listed APIs are not followed.
- No type information: Redis and BullMQ calls are matched only in files that
  import the library. A client created in another file and used in a file
  without that import is missed; in a file importing `redis`, a
  `set(k, v, "EX", n)` call on some other object would be matched.
- The analyzer does not know execution order, so it emits operation hints, not
  a workflow.
- A presigned URL's effective lifetime is also bounded by the credentials that
  signed it; those are not visible in source (each fact notes this).
- Facts state what the source says; they do not prove runtime behaviour, and an
  empty report does not mean the code has no lifetime problems.

## Safety

- Files are read, never executed or imported. Directories are walked without
  following symbolic links; `node_modules`, `dist`, `build`, `coverage`, `.git`
  and declaration files are skipped.
- Limits: 10 000 files (`maxFiles`) and 1 MiB per file (`maxFileBytes`) by
  default; skipped files are listed with a reason.
- The report copies no argument text other than durations and Redis key
  literals; secret-looking keys (AWS keys, JWTs, signed URLs) are replaced by a
  call-site id.

## Implementation notes

The analyzer uses the TypeScript compiler API's parser
(`ts.createSourceFile`) from `typescript@6.0.3` (Apache-2.0, no dependencies).
The repository builds with TypeScript 7.0.2, whose npm package exposes only an
unstable JavaScript API, so the analyzer pins the last JavaScript-based
TypeScript for parsing. `ts-morph` was not used: it bundles its own TypeScript
copy and adds dependencies for features (type checking, project loading) this
syntactic matcher does not need.
