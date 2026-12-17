# Security policy

## Supported versions

ExpiryGraph is pre-1.0. Security fixes are made on the latest minor version.

## Reporting a vulnerability

Please report vulnerabilities privately through the repository's private
vulnerability reporting ("Report a vulnerability" on the Security tab) once the
repository is public. Do not open a public issue. Include a minimal input that
reproduces the problem and the version or commit you tested.

## What ExpiryGraph protects

- **No secrets needed.** The engine works on lifetimes only. Resource metadata
  is sanitized: keys that suggest secrets are dropped and values that look like
  JWTs, AWS access keys or signed URLs are replaced with `[REDACTED]`.
- **Untrusted input.** Configuration and API input are validated with strict
  schemas (unknown fields rejected). Ids are pattern-restricted and reserved
  object keys are refused. Internal lookups use `Map`; metadata objects have a
  null prototype.
- **Resource exhaustion.** Limits on resources, operations, dependencies per
  node, graph depth, retry attempts, access offsets and checkpoints are checked
  before traversal. Graph algorithms are iterative, so deep graphs cannot
  overflow the stack.
- **No code execution or I/O.** The core performs no network, file system,
  shell or `eval` operations.

## What ExpiryGraph does not claim

A `VALID` verdict means the declared temporal constraints hold under the
model's assumptions. It does **not** prove authentication, authorization, that
a resource exists, or that a downstream call will succeed. Verdicts depend on
the accuracy of the declared lifetimes and durations.

The full threat model is in [ARCHITECTURE.md](ARCHITECTURE.md#6-threat-model-sketch).
