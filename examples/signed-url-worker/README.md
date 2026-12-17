# Signed URL outlived by its signing credentials

Spec scenarios 1 and 2: an S3 presigned URL expires while a job waits in a queue, and it expires earlier than its own lifetime because the credentials that signed it expire first.

- `unsafe.yaml`: the URL is valid for 60 minutes but is bounded by 30-minute STS credentials; the download starts at minute 40.
- `safe.yaml`: the credentials last 1 hour, more than the 40 minutes plus a 5-minute safety buffer.

Run from the repository root after `bun install && bun run build`
(`expirygraph` below is `node packages/cli/dist/bin.js`). Output captured
from a real run with `NO_COLOR=1`:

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
$ echo $?
1
```

```text
$ expirygraph check examples/signed-url-worker/safe.yaml --now 2026-01-01T00:00:00Z
ExpiryGraph workflow video-processing
  file safe.yaml · evaluated 2026-01-01T00:00:00.000Z · starts 2026-01-01T00:00:00.000Z

  No findings.

Result: VALID · 0 violation(s), 0 unknown, 1 requirement(s) checked · exit 0
  VALID means the declared lifetimes fit under the model's assumptions, not that access will succeed.
$ echo $?
0
```
