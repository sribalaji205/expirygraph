# Human approval longer than the resource lifetime

Spec scenario 4: a human approval step takes longer than the remaining lifetime of the URL the next step needs.

- `unsafe.yaml`: approval can take 4 hours; the upload URL lasts 30 minutes and must stay valid for the whole publish step.
- `safe.yaml`: the approval request expires after 10 minutes (the workflow fails closed), so publishing ends by minute 25.

Run from the repository root after `bun install && bun run build`
(`expirygraph` below is `node packages/cli/dist/bin.js`). Output captured
from a real run with `NO_COLOR=1`:

```text
$ expirygraph check examples/human-approval/unsafe.yaml --now 2026-01-01T00:00:00Z
ExpiryGraph workflow release-approval
  file unsafe.yaml · evaluated 2026-01-01T00:00:00.000Z · starts 2026-01-01T00:00:00.000Z

VIOLATION Violations (1)
  EG002 INSUFFICIENT_LIFETIME [error]
    resource upload-url · operation publish
    Operation "publish" needs "upload-url" at +4h15m (ENTIRE_EXECUTION: until its latest attempt ends), but "upload-url" is valid only until +30m; an approval step on the path can take up to 4h. Lifetime deficit: 3h45m.
    needed until +4h15m · expires +30m
    available 30m · required 4h15m · deficit 3h45m
    assumes: "upload-url" has no createdAt; it is assumed to be issued at the workflow start.
    fix (EXTEND_LIFETIME): Give "upload-url" at least 3h45m1ms more lifetime, issue it closer to "publish", or shorten the steps before it.

Result: VIOLATION · 1 violation(s), 0 unknown, 1 requirement(s) checked · exit 1
$ echo $?
1
```

```text
$ expirygraph check examples/human-approval/safe.yaml --now 2026-01-01T00:00:00Z
ExpiryGraph workflow release-approval
  file safe.yaml · evaluated 2026-01-01T00:00:00.000Z · starts 2026-01-01T00:00:00.000Z

  No findings.

Result: VALID · 0 violation(s), 0 unknown, 1 requirement(s) checked · exit 0
  VALID means the declared lifetimes fit under the model's assumptions, not that access will succeed.
$ echo $?
0
```
