# @expirygraph/core

The deterministic temporal validation engine behind ExpiryGraph: it detects
operations that may need a resource after that resource has expired.

- No I/O, no timers, injected clock; depends only on `zod`.
- Verdicts: `VALID`, `VIOLATION`, `UNKNOWN` (missing information is never safe).
- Rules EG001–EG010 with evidence, assumptions and remediation.

See the repository [README](../../README.md) and
[ARCHITECTURE.md](../../ARCHITECTURE.md) for the model and API.

License: Apache-2.0.
