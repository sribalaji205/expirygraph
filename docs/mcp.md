# MCP server

`@expirygraph/mcp-server` lets AI agents check resource lifetimes before they
act: before a tool call that uses a token, before resuming from a checkpoint,
before a long wait such as human approval. It is a local
[Model Context Protocol](https://modelcontextprotocol.io) server over stdio,
built on the official MCP TypeScript SDK (`@modelcontextprotocol/sdk`).

It needs no LLM, API key, cloud account or network. It is not published to npm
yet, so build it from the repository.

## Run it

```sh
bun install
bun run build
node packages/mcp-server/dist/bin.js          # or: expirygraph-mcp
node packages/cli/dist/bin.js mcp             # same server through the CLI
```

`--now <ISO-8601>` pins the server clock, for tests and reproducible examples.
The server writes MCP messages to stdout and a single diagnostic line
(`expirygraph-mcp: ready on stdio`) to stderr. It exits when the client closes
stdin.

`expirygraph mcp` loads the server package only when that command runs, so the
CLI's other commands never load the MCP SDK. The server is an optional peer
dependency of the CLI: without it installed, `expirygraph mcp` prints an install
hint and exits 2.

## Claude configuration

Claude Desktop (`claude_desktop_config.json`) or any MCP host that launches
local stdio servers; use the absolute path to your checkout:

```json
{
  "mcpServers": {
    "expirygraph": {
      "command": "node",
      "args": ["/absolute/path/to/expirygraph/packages/mcp-server/dist/bin.js"]
    }
  }
}
```

Claude Code:

```sh
claude mcp add expirygraph -- node /absolute/path/to/expirygraph/packages/mcp-server/dist/bin.js
```

No environment variables or credentials are needed.

## Tools

Every tool returns `structuredContent` (machine-readable) and a one-line text
summary. Validation results put the most important finding's numbers at the
top level, so an agent can branch on them directly:

```json
{
  "verdict": "VIOLATION",
  "resourceId": "input-video",
  "operationId": "download",
  "availableLifetimeMs": 1800000,
  "requiredLifetimeMs": 2400000,
  "deficitMs": 600000,
  "recommendation": "EXTEND_DEPENDENCY_LIFETIME",
  "findings": [{ "ruleId": "EG003", "code": "DEPENDENCY_EXPIRES_EARLIER", "...": "..." }]
}
```

`verdict` is `VALID`, `VIOLATION` or `UNKNOWN`. `UNKNOWN` means there is not
enough information (an unbounded duration, an unknown expiry); treat it as not
safe.

| Tool | Input | Returns |
|---|---|---|
| `register_resource` | `id`, `type`, and `ttl`, `expiresAt` and/or `createdAt`; optional `dependencies` (`BOUNDED_BY`, `REQUIRED_AT_ISSUE`, `INFORMATIONAL`), `expiration`, `refresh`, safe `metadata` | the stored resource with remaining lifetime |
| `update_resource` | `id`, `patch` (any resource field) | the updated resource |
| `list_resources` | — | every resource with `status`, `remainingMs`, `effectiveExpiresAt`, `boundBy` |
| `check_resource` | `id`, optional `requiredFor` (duration) or `requiredUntil` (instant) | `verdict`, `availableLifetimeMs`, `requiredLifetimeMs`, `deficitMs`, `recommendation` |
| `validate_operation` | `operation` (requirements must state `semantics`), optional `startAt` | validation result |
| `validate_workflow` | `workflow` (sequential, parallel and conditional operations, queues, retries, approvals, checkpoints) | validation result |
| `validate_checkpoint` | `checkpoint`: `id`, `resources` it holds, optional `remaining` operations and `resumeAt` | validation result |
| `recommend_refresh` | exactly one of `operation` or `workflow` | `recommendations` (resource, action, deficit, rules), `performed: false` |
| `explain_violation` | `rule`: id (`EG003`) or code (`DEPENDENCY_EXPIRES_EARLIER`) | title and description |

Times accept ISO-8601 strings, epoch milliseconds or `{ "offset": "10m" }`
(relative to now); durations accept `"30m"`, `"PT1H"` or milliseconds. Every
requirement must state its consumption semantics (`START_ONLY`,
`ENTIRE_EXECUTION`, `AT_CONSUMPTION`, `REPEATED_ACCESS`); there is no default.

`check_resource` treats the expiry instant as already expired: needing a
resource for exactly its remaining lifetime is a `VIOLATION` with
`deficitMs: 0`.

## Errors

Tool errors come back as results with `isError: true`, a text line
`CODE: message`, and `structuredContent.error = { code, message }`. Codes are
stable:

| Code | Meaning |
|---|---|
| `INVALID_INPUT` | The arguments are malformed or inconsistent (bad duration, duplicate id, both `requiredFor` and `requiredUntil`). |
| `SECRET_REFUSED` | An argument looks like a token, key or signed URL, a URL with a query string, or a value under a secret-named metadata key. Nothing was stored. |
| `LIMIT_EXCEEDED` | A session or request limit was reached. |
| `NOT_FOUND` | The resource or rule does not exist. |
| `INTERNAL_ERROR` | Unexpected failure; no details are returned. |

Arguments that fail the tool's input schema (a missing required field, a wrong
type, an unknown field inside a resource, operation, workflow or checkpoint
object) are rejected by the MCP SDK before the tool runs, also as `isError`
results.

Error messages name the field, never its value.

## Limits

Per session (one server process):

| Limit | Default |
|---|---|
| Resources | 1 000 |
| Operations per validation | 500 |
| Dependencies / predecessors / requirements per node | 100 |
| Dependency chain depth | 200 |
| Retry attempts | 20 |
| Access offsets | 200 |
| Checkpoints | 100 |
| Tool arguments (serialized JSON) | 256 KiB |
| One stdio message | 1 MiB (the transport refuses larger messages) |

Embedders can change them with `createExpiryGraphServer({ limits, maxRequestBytes })`.

## Security

- **State.** One in-memory graph per server instance. Over stdio that is one
  per process, so sessions never share resources. Nothing is written to disk.
- **No secrets.** Only lifetime metadata is accepted. Tokens, keys, signed URLs,
  URLs with query strings and secret-named metadata keys are refused, not
  stored, and not echoed in errors.
- **No side effects.** No tool runs commands, makes network requests, or
  refreshes or rotates anything. `recommend_refresh` only recommends; refreshing
  is the application's job, after which it calls `update_resource` and
  validates again.
- **Logging.** Diagnostics go to stderr only and never include request data;
  transport errors are logged by error class only.
- **What `VALID` means.** The declared lifetimes fit the plan under the model's
  assumptions. It does not prove authentication, authorization, that a resource
  exists, or that the operation will succeed.

## Embedding

```ts
import { createExpiryGraphServer } from "@expirygraph/mcp-server";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const { server } = createExpiryGraphServer({ limits: { maxResources: 200 } });
await server.connect(new StdioServerTransport());
```

`serveStdio()` does the same with the default limits and the 1 MiB message cap.

## Examples

[examples/agents](../examples/agents) has four deterministic agent scenarios;
example A drives this server over stdio with the official MCP client.
