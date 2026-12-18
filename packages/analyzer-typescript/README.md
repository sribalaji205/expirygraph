# @expirygraph/analyzer-typescript

Static pattern analyzer for [ExpiryGraph](https://github.com/sribalaji205/expirygraph).
It reads TypeScript and JavaScript files (without running them) and extracts
the lifetimes the source states: S3 presigned URL `expiresIn`, JWT expiry
(jsonwebtoken, jose), Redis TTLs, BullMQ and SQS queue delays, Temporal and
Step Functions timeouts. It returns facts with `file:line:column` and
certainty (`explicit` literal vs `inferred` constant or library default),
`UNKNOWN` limitations for values only known at runtime, and a partial
configuration of resource contracts.

```ts
import { analyzePaths } from "@expirygraph/analyzer-typescript";

const report = analyzePaths(["src"]);
console.log(report.facts, report.limitations, report.config.resources);
```

Or through the CLI: `expirygraph analyze src --format yaml`.

It is a pattern matcher for a short, documented list of call shapes, one file
at a time, with no type information. It never guesses a value and never claims
to understand the whole program. Patterns, certainty and limitations:
[docs/analyzer.md](https://github.com/sribalaji205/expirygraph/blob/main/docs/analyzer.md).

Not published to npm yet. Apache-2.0.
