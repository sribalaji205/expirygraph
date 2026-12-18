# Agent examples

Four deterministic scenarios from the specification (§14). Each one:

1. shows what fails without lifetime validation,
2. registers resource metadata with ExpiryGraph,
3. validates the planned operation, workflow or checkpoint,
4. receives a structured violation,
5. performs an authorized local refresh (a mock in the application, never the
   server or SDK on its own),
6. revalidates before continuing.

No AI provider, network or real credentials are involved. Clocks are pinned,
so the output is the same on every run. Run them after `bun run build`:

```sh
node examples/agents/a-expiring-resource.ts
node examples/agents/b-checkpoint-resume.ts
node examples/agents/c-human-approval.ts
node examples/agents/d-multi-agent.ts
```

`node scripts/smoke-mcp.mjs` runs all four and checks the flow and that no
token or URL appears in the output.

## A. A resource expires before the next operation (over MCP)

`a-expiring-resource.ts` starts the real MCP server
(`packages/mcp-server/dist/bin.js`) and talks to it over stdio with the
official MCP client, as an MCP host would. The agent's plan fetches a report
with an API token, analyses it for up to 15 minutes, then uploads the summary
with the same 10-minute token.

```
1. Without lifetime validation
   the token lasts 10m; upload-summary runs at +16m -> HTTP 401 after 16 minutes of work

2. Register metadata through MCP (never the token itself)
   a raw token is refused: SECRET_REFUSED

3. Validate the plan
   verdict VIOLATION
   api-token for upload-summary: available 600000 ms, required 1020000 ms, deficit 420000 ms
   recommend_refresh: api-token REFRESH_RESOURCE (performed: false)

4. Authorized local refresh (mock), then revalidate
   verdict after revalidation VALID

Server stderr: 1 line(s): expirygraph-mcp: ready on stdio
```

## B. Resuming from a checkpoint with an expired document reference

`b-checkpoint-resume.ts` uses the SDK. The checkpoint saved a one-hour document
link; the agent resumes two hours later and validates the checkpoint before
reading anything.

```
1. Without lifetime validation
   the checkpoint saved a 1h document link at 09:00; the agent resumes at 11:00 -> HTTP 403 on first read

2. Register metadata at checkpoint time
   doc-link remaining at 09:00: 60m

3. Resume two hours later and validate the checkpoint first
   verdict VIOLATION
   EG009 STALE_CHECKPOINT_RESOURCE on doc-link; recommendation REVALIDATE_AFTER_RESUME

4. Authorized local refresh (mock), then revalidate
   doc-link: refreshed
   checkpoint verdict after revalidation VALID
```

## C. Human approval outlasts a credential

`c-human-approval.ts`: a deploy credential requested up front cannot survive a
four-hour approval wait. Refreshing it now would not help, so the application's
callback issues it when the approval completes instead.

```
1. Without lifetime validation
   the agent gets a 1h deploy credential at 09:00; approval can take 4h -> deploy fails after approval

2. Register metadata

3. Validate the plan
   verdict VIOLATION
   EG002 INSUFFICIENT_LIFETIME: deficit 205m; recommendation EXTEND_LIFETIME

4. Authorized local refresh (mock), then revalidate
   deploy-credential: refreshed (issued after approval)
   verdict after revalidation VALID
```

## D. Producer and consumer agents

`d-multi-agent.ts`: the producer keeps the presigned URL to itself and hands
over only lifetime metadata. The consumer validates its own plan (queue, then
stream for up to 20 minutes) before accepting, and asks the producer to
re-issue with a long enough lifetime.

```
1. Without lifetime validation
   the producer signs a 15m URL; the consumer starts streaming at +10m for 20m -> fails mid-stream at +15m

2. Producer hands over metadata only
   handoff: {"resource":{"id":"dataset-url","type":"s3-presigned-url","createdAt":"2026-01-01T09:00:00.000Z","ttl":"15m"}}

3. Consumer validates its plan before accepting
   verdict VIOLATION
   EG002 INSUFFICIENT_LIFETIME: deficit 15m

4. Authorized refresh (mock): consumer asks the producer to re-issue, then revalidates
   producer re-issued with ttl 35m
   verdict after revalidation VALID
```

Output above is from a real run (`node examples/agents/<name>.ts` on Node
24.22.3).
