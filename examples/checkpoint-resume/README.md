# Agent resumes from a checkpoint with a stale resource

Spec scenario 3: an AI agent resumes from a checkpoint that holds a signed document link.

- `unsafe.yaml`: the link was issued at 00:00 for 1 hour; the agent resumes at 03:00.
- `safe.yaml`: the agent resumes at 00:30 and its 10-minute step ends at 00:40, before the link expires.

Run from the repository root after `bun install && bun run build`
(`expirygraph` below is `node packages/cli/dist/bin.js`). Checkpoint files carry their own `resumeAt`, so the output does not depend on `--now`.

Output captured
from a real run with `NO_COLOR=1`:

```text
$ expirygraph check examples/checkpoint-resume/unsafe.yaml
ExpiryGraph checkpoint research-agent
  file unsafe.yaml · evaluated 2026-01-01T03:00:00.000Z · starts 2026-01-01T03:00:00.000Z

VIOLATION Violations (1)
  EG009 STALE_CHECKPOINT_RESOURCE [error]
    resource source-document · operation summarize
    "source-document" from checkpoint "research-agent" expired at -2h, before resume at +0ms; operation "summarize" would use a stale resource.
    needed until +10m · expires -2h
    available none (already expired 2h before the start) · required 10m · deficit 2h10m
    fix (REVALIDATE_AFTER_RESUME): Store a reference instead of "source-document" in the checkpoint and reissue it after resuming, then revalidate.

Result: VIOLATION · 1 violation(s), 0 unknown, 1 requirement(s) checked · exit 1
$ echo $?
1
```

```text
$ expirygraph check examples/checkpoint-resume/safe.yaml
ExpiryGraph checkpoint research-agent
  file safe.yaml · evaluated 2026-01-01T00:30:00.000Z · starts 2026-01-01T00:30:00.000Z

  No findings.

Result: VALID · 0 violation(s), 0 unknown, 1 requirement(s) checked · exit 0
  VALID means the declared lifetimes fit under the model's assumptions, not that access will succeed.
$ echo $?
0
```
