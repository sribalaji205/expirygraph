# Retries after the credential has expired

Spec scenario 5: a retry runs after the access token it needs has expired.

- `unsafe.yaml`: a 15-minute token, 4-minute attempts, up to 4 attempts with 1m/2m/4m backoff; the last attempt can start at minute 19.
- `safe.yaml`: at most 3 attempts, so the last one starts by minute 11.

Run from the repository root after `bun install && bun run build`
(`expirygraph` below is `node packages/cli/dist/bin.js`). Output captured
from a real run with `NO_COLOR=1`:

```text
$ expirygraph check examples/credential-expiration/unsafe.yaml --now 2026-01-01T00:00:00Z
ExpiryGraph workflow nightly-sync
  file unsafe.yaml · evaluated 2026-01-01T00:00:00.000Z · starts 2026-01-01T00:00:00.000Z

VIOLATION Violations (1)
  EG005 RETRY_WINDOW_EXCEEDS_LIFETIME [error]
    resource api-token · operation sync
    Operation "sync" needs "api-token" at +19m (START_ONLY: when its latest attempt starts), but "api-token" is valid only until +15m; the first attempt is fine, but retries (4 attempts over 19m) run past its expiry. Lifetime deficit: 4m.
    needed until +19m · expires +15m
    available 15m · required 19m · deficit 4m
    assumes: Retries are timed worst case: every failed attempt is assumed to run for its full maxDuration.
    assumes: "api-token" has no createdAt; it is assumed to be issued at the workflow start.
    fix (BOUND_RETRIES): Reduce attempts or backoff for "sync", or refresh "api-token" before each retry.
    also matched: EG002

Result: VIOLATION · 1 violation(s), 0 unknown, 1 requirement(s) checked · exit 1
$ echo $?
1
```

```text
$ expirygraph check examples/credential-expiration/safe.yaml --now 2026-01-01T00:00:00Z
ExpiryGraph workflow nightly-sync
  file safe.yaml · evaluated 2026-01-01T00:00:00.000Z · starts 2026-01-01T00:00:00.000Z

  No findings.

Result: VALID · 0 violation(s), 0 unknown, 1 requirement(s) checked · exit 0
  VALID means the declared lifetimes fit under the model's assumptions, not that access will succeed.
$ echo $?
0
```
