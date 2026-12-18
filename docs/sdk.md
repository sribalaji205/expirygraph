# Runtime SDK (`@expirygraph/sdk`)

The SDK validates resource lifetimes inside a running application: register
what you hold (metadata only), validate an operation or workflow before you
start it, and, if you choose, refresh resources through your own callbacks and
validate again.

Not published to npm yet; build from source (`bun install && bun run build`).

## What it never does

- It never stores tokens, signed URLs, keys or signatures. It accepts lifetime
  metadata; ids and types that look like secrets are refused, metadata is
  sanitized, and free-text details have secrets and whole URLs replaced.
- It never refreshes anything on its own and makes no network requests.
  Refreshing happens only in callbacks the application registers, and only
  when the application calls `refreshAndRevalidate`.
- It creates no background timers. The only timer is the per-attempt timeout
  around a refresh callback, which is always cleared.

`VALID` means the declared lifetimes fit under the model's assumptions. It does
not prove authentication, authorization, that a resource exists, or that a
request will succeed.

## Quick example

```ts
import { ExpiryGraph } from "@expirygraph/sdk";

const graph = new ExpiryGraph(); // or new ExpiryGraph({ clock }) in tests

graph.registerResource({ id: "signing-credential", type: "aws-sts", ttl: "30m" });
graph.registerResource({ id: "input-video", type: "s3-presigned-url", ttl: "60m", dependencies: ["signing-credential"] });

const { report, cached, validUntil } = graph.validateWorkflow({
  id: "video-processing",
  operations: [
    { id: "queue-wait", kind: "queue", maxDuration: "25m" },
    { id: "preprocess", dependsOn: ["queue-wait"], maxDuration: "15m" },
    {
      id: "download",
      dependsOn: ["preprocess"],
      maxDuration: "5m",
      requiredResources: [{ id: "input-video", semantics: "START_ONLY" }],
    },
  ],
});
// report.verdict === "VIOLATION", report.findings[0].ruleId === "EG003", deficit 10 minutes
```

`examples/sdk-worker/main.ts` runs the full flow (adapters, violation,
refresh, revalidation) with plain Node after a build.

## API

| Method | Purpose |
|---|---|
| `new ExpiryGraph({ clock?, limits?, modelOptions?, cacheSize? })` | Create a graph. `clock` defaults to the system clock; `cacheSize` (default 256, 0 disables) bounds cached results. |
| `registerResource(input)` | Register metadata. A `ttl` without `createdAt` is anchored at the current instant. Throws on duplicates or invalid input. |
| `updateResource(id, patch)` | Change fields of a registered resource. |
| `removeResource(id)` | Remove it; returns false if it was not registered. |
| `getResource(id)`, `listResources()` | Read normalized metadata. |
| `remainingLifetime(id)` | Remaining ms after dependencies (`null` when unknown or never), `effectiveExpiresAt`, `boundBy`, `expired`. |
| `validateOperation(op, { startAt? })` | Validate one operation; without `startAt` it starts now. |
| `validateWorkflow(workflow)` | Validate a workflow; without `startAt` it starts now. |
| `validateCheckpoint({ id, resources, remaining?, resumeAt? })` | Check that resources captured in a checkpoint are still valid at resume, and that remaining steps fit. Not cached. |
| `subscribe(listener, types?)` | Typed events; returns an unsubscribe function. |
| `registerRule(rule)` | Add a custom rule (`Rule` from core). |
| `registerAdapter(adapter)`, `registerFromAdapter(name, id, input, overrides?)` | Extract metadata with an adapter and register it. See [adapters.md](adapters.md). |
| `registerRefreshHandler(type, handler, { maxAttempts?, timeoutMs? })` | Authorize refreshing resources of one type. |
| `refreshAndRevalidate({ operation \| workflow }, { onlyResources? })` | Validate, refresh what the findings call for, and validate again if anything was refreshed. |

### Consumption semantics are required

Every requirement must say when the resource has to be valid:

```ts
requiredResources: [{ id: "input-video", semantics: "START_ONLY" }]
```

`START_ONLY`, `ENTIRE_EXECUTION`, `AT_CONSUMPTION` (with `consumptionAt`) or
`REPEATED_ACCESS` (with `accessOffsets` / `accessInterval`). A bare id or a
missing `semantics` throws `InputValidationError`; the SDK has no default.

### Only what the target needs is evaluated

A validation uses the resources its operations require plus their dependencies,
transitively. Unrelated registered resources (even broken ones) do not affect
the result.

### Cached results

Results are cached per target and reused while:

- the metadata versions of every resource in the target's dependency closure
  are unchanged (a change to an unrelated resource does not invalidate), and
- the clock is before `validUntil`, the next instant at which time alone could
  change the result: when a resource would count as expired, or, for
  workflows without `startAt` (which start "now"), when a requirement's margin
  or one of the margins rules use to pick an explanation reaches zero.

Operations with absolute `earliestStart`/`latestStart` in a workflow without
`startAt`, and any graph with custom rules, are reused only at the same
instant. A cached result says `cached: true`; its report's numbers
(`evaluatedAt`, available lifetime) are from the original evaluation. A
property test checks that cached and fresh results always have the same
verdict and findings.

### Events

Delivered synchronously, after the state change they report:

| Type | Fields |
|---|---|
| `resource.registered`, `resource.updated` | `resourceId`, `version` |
| `resource.removed` | `resourceId` |
| `validation.completed` | `target` (`operation`/`workflow`/`checkpoint`), `targetId`, `verdict`, `cached`, `violations`, `unknowns` |
| `refresh.attempted` | `resourceId`, `attempt` |
| `refresh.succeeded` | `resourceId`, `attempts` |
| `refresh.failed` | `resourceId`, `attempts`, `reason` |
| `refresh.skipped` | `resourceId`, `reason` |

A listener that throws propagates its exception to the caller of the method
that emitted the event; the state change has already been applied.

### Refresh callbacks

```ts
graph.registerRefreshHandler(
  "s3-presigned-url",
  async ({ resourceId, attempt, signal, trigger }) => {
    // Your code: re-sign the URL (signal aborts on timeout).
    return { ttl: "1h" }; // the new lifetime; createdAt defaults to now
  },
  { maxAttempts: 2, timeoutMs: 10_000 },
);

const result = await graph.refreshAndRevalidate({ workflow });
// result.refreshed: [{ resourceId, outcome: "refreshed" | "failed" | "skipped", attempts, reason? }]
// result.after: present (a new evaluation) whenever anything was refreshed
// result.verdict: the verdict to act on
```

- Only `VIOLATION` findings whose remediation is a refresh, re-issue or
  lifetime extension are acted on. For `EG003`, the bounding dependency is
  refreshed first, then the resource itself.
- A resource is skipped when no handler is registered for its type, it is not
  in `onlyResources`, it declares `refresh.refreshable: false`, or its
  `refresh.maxRefreshes` has been reached.
- Attempts are bounded (1–5, default 2) and each has a timeout (default 10 s).
  A thrown error, `null`, a result without `expiresAt`/`ttl`, or an invalid
  lifetime counts as a failed attempt; the old metadata stays.
- A refreshed resource is treated as newly issued (`createdAt` defaults to
  now); its dependencies and refresh settings are kept.
- **Refreshing a dependency does not rescue what was issued under it.** A URL
  signed with credentials that are later refreshed still dies with the old
  credentials. When a resource is replaced, everything `BOUNDED_BY` it is
  pinned to the old instance's expiry until it is re-issued itself (refreshed,
  re-extracted, or its lifetime updated). `remainingLifetime` reports such a
  bound as `"<dependency> (previous issue)"`.

## Limitations

- Checkpoint validations are not cached.
- A cached report keeps the numbers from its original evaluation.
- Custom rules disable time-based reuse of cached results.
- Sliding TTLs (reset on access) are not modelled.
