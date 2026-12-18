# expirygraph (CLI)

Command-line checks for incompatible resource lifetimes: finds operations in a
workflow, async job or AI agent pipeline that may need a signed URL,
credential, token or temporary file after it has expired.

Status: pre-release (0.1.0), built from source; not published to npm yet. Requires Node.js
22.12 or newer.

```sh
expirygraph init                      # writes expirygraph.yaml (unsafe on purpose)
expirygraph check expirygraph.yaml    # exit 1: EG003, 10 minutes short
expirygraph check expirygraph.yaml --format json
expirygraph graph expirygraph.yaml --format mermaid
expirygraph simulate expirygraph.yaml
expirygraph explain EG003
```

Exit codes: 0 passed, 1 violations, 2 invalid input or error, 3 inconclusive
(`UNKNOWN`; use `--no-fail-on-unknown` to pass on it).

Full reference: [docs/cli.md](https://github.com/sribalaji205/expirygraph/blob/main/docs/cli.md).
Licensed under Apache-2.0.
