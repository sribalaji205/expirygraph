// Example A: an agent is about to use a token that will expire before its
// next operation. The agent talks to the real ExpiryGraph MCP server over
// stdio, exactly as an MCP host would. Run after `bun run build`:
//   node examples/agents/a-expiring-resource.ts
//
// Deterministic and local: the server clock is pinned with --now, the
// "refresh" is a mock that issues new token metadata, and no AI provider or
// network is involved.

import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const NOW = "2026-01-01T09:00:00Z";
const serverBin = fileURLToPath(new URL("../../packages/mcp-server/dist/bin.js", import.meta.url));
const log = (line = "") => process.stdout.write(`${line}\n`);

interface ToolResult {
  readonly isError?: boolean;
  readonly structuredContent?: Record<string, unknown>;
}

// The agent's plan: fetch a report with an API token, analyse it (up to 15
// minutes), then upload the summary with the same token.
const plan = {
  id: "report-agent",
  operations: [
    { id: "fetch-report", maxDuration: "1m", requiredResources: [{ id: "api-token", semantics: "START_ONLY" }] },
    { id: "analyse", dependsOn: ["fetch-report"], maxDuration: "15m" },
    {
      id: "upload-summary",
      dependsOn: ["analyse"],
      maxDuration: "1m",
      requiredResources: [{ id: "api-token", semantics: "ENTIRE_EXECUTION" }],
    },
  ],
};

log("1. Without lifetime validation");
log("   the token lasts 10m; upload-summary runs at +16m -> HTTP 401 after 16 minutes of work");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverBin, "--now", NOW],
  stderr: "pipe",
});
const serverStderr: string[] = [];
transport.stderr?.on("data", (chunk: Buffer) => serverStderr.push(chunk.toString("utf8")));
const client = new Client({ name: "example-agent-a", version: "0.0.0" });
await client.connect(transport);
const call = async (name: string, args: Record<string, unknown>) =>
  (await client.callTool({ name, arguments: args })) as ToolResult;

log("\n2. Register metadata through MCP (never the token itself)");
await call("register_resource", { id: "api-token", type: "oauth-access-token", ttl: "10m" });
const refused = await call("register_resource", {
  id: "raw",
  type: "jwt",
  metadata: { value: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZ2VudCJ9.c2lnbmF0dXJl" },
});
log(`   a raw token is refused: ${(refused.structuredContent?.error as { code?: string } | undefined)?.code}`);

log("\n3. Validate the plan");
const first = (await call("validate_workflow", { workflow: plan })).structuredContent ?? {};
log(`   verdict ${first.verdict}`);
log(
  `   ${first.resourceId} for ${first.operationId}: available ${first.availableLifetimeMs} ms, required ${first.requiredLifetimeMs} ms, deficit ${first.deficitMs} ms`,
);
const advice = (await call("recommend_refresh", { workflow: plan })).structuredContent ?? {};
const recs = (advice.recommendations as { resourceId: string; action: string }[]) ?? [];
log(
  `   recommend_refresh: ${recs.map((r) => `${r.resourceId} ${r.action}`).join(", ")} (performed: ${advice.performed})`,
);

log("\n4. Authorized local refresh (mock), then revalidate");
// The application, not the server, refreshes. Here it obtains a token valid
// for one hour and tells the server about the new lifetime only.
await call("update_resource", { id: "api-token", patch: { createdAt: NOW, ttl: "1h" } });
const second = (await call("validate_workflow", { workflow: plan })).structuredContent ?? {};
log(`   verdict after revalidation ${second.verdict}`);

await client.close();
const diagnostics = serverStderr.join("").split("\n").filter(Boolean);
log(`\nServer stderr: ${diagnostics.length} line(s): ${diagnostics.join(" | ")}`);

const ok =
  first.verdict === "VIOLATION" &&
  first.deficitMs === 7 * 60_000 &&
  recs.some((r) => r.resourceId === "api-token") &&
  advice.performed === false &&
  second.verdict === "VALID" &&
  diagnostics.every((l) => l.startsWith("expirygraph-mcp:"));
process.exitCode = ok ? 0 : 1;
