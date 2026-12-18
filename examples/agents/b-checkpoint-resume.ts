// Example B: an agent resumes from a checkpoint that holds a document link
// which expired while the agent was paused. Uses the runtime SDK in-process.
//   node examples/agents/b-checkpoint-resume.ts

import { ExpiryGraph, ManualClock, type OperationSpec } from "@expirygraph/sdk";

const MIN = 60_000;
const START = Date.parse("2026-01-01T09:00:00Z");
const clock = new ManualClock(START);
const log = (line = "") => process.stdout.write(`${line}\n`);

const summarize: OperationSpec = {
  id: "summarize-document",
  maxDuration: "5m",
  requiredResources: [{ id: "doc-link", semantics: "START_ONLY" }],
};

log("1. Without lifetime validation");
log("   the checkpoint saved a 1h document link at 09:00; the agent resumes at 11:00 -> HTTP 403 on first read");

const graph = new ExpiryGraph({ clock });
log("\n2. Register metadata at checkpoint time");
graph.registerResource({ id: "doc-link", type: "signed-url", ttl: "1h" });
log(`   doc-link remaining at 09:00: ${(graph.remainingLifetime("doc-link").remainingMs ?? 0) / MIN}m`);

log("\n3. Resume two hours later and validate the checkpoint first");
clock.advance(120 * MIN);
const first = graph.validateCheckpoint({ id: "cp-0900", resources: ["doc-link"], remaining: [summarize] });
const finding = first.report.findings.find((f) => f.verdict === "VIOLATION");
log(`   verdict ${first.report.verdict}`);
if (finding)
  log(`   ${finding.ruleId} ${finding.code} on ${finding.resourceId}; recommendation ${finding.remediation.action}`);

log("\n4. Authorized local refresh (mock), then revalidate");
// The application authorizes re-signing document links; the callback is a mock.
graph.registerRefreshHandler("signed-url", () => ({ createdAt: clock.now(), ttl: "1h" }), { maxAttempts: 1 });
const refreshed = await graph.refreshAndRevalidate({ operation: summarize });
for (const r of refreshed.refreshed) log(`   ${r.resourceId}: ${r.outcome}`);
const second = graph.validateCheckpoint({ id: "cp-0900", resources: ["doc-link"], remaining: [summarize] });
log(`   checkpoint verdict after revalidation ${second.report.verdict}`);

const ok =
  first.report.verdict === "VIOLATION" &&
  refreshed.refreshed.some((r) => r.resourceId === "doc-link" && r.outcome === "refreshed") &&
  second.report.verdict === "VALID";
process.exitCode = ok ? 0 : 1;
