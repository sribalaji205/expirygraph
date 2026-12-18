// Example C: an agent waits for human approval before deploying, and the
// deploy credential it requested up front expires during the wait.
//   node examples/agents/c-human-approval.ts

import { ExpiryGraph, fixedClock, type WorkflowSpec } from "@expirygraph/sdk";

const START = Date.parse("2026-01-01T09:00:00Z");
const log = (line = "") => process.stdout.write(`${line}\n`);

const workflow: WorkflowSpec = {
  id: "release-agent",
  operations: [
    { id: "prepare-release", maxDuration: "10m" },
    { id: "human-approval", kind: "approval", dependsOn: ["prepare-release"], maxDuration: "4h" },
    {
      id: "deploy",
      dependsOn: ["human-approval"],
      maxDuration: "15m",
      requiredResources: [{ id: "deploy-credential", semantics: "ENTIRE_EXECUTION" }],
    },
  ],
};

log("1. Without lifetime validation");
log("   the agent gets a 1h deploy credential at 09:00; approval can take 4h -> deploy fails after approval");

const graph = new ExpiryGraph({ clock: fixedClock(START) });
log("\n2. Register metadata");
graph.registerResource({ id: "deploy-credential", type: "aws-sts", ttl: "1h" });

log("\n3. Validate the plan");
const first = graph.validateWorkflow(workflow);
const finding = first.report.findings.find((f) => f.verdict === "VIOLATION");
log(`   verdict ${first.report.verdict}`);
if (finding) {
  log(
    `   ${finding.ruleId} ${finding.code}: deficit ${(finding.evidence.deficitMs ?? 0) / 60_000}m; recommendation ${finding.remediation.action}`,
  );
}

log("\n4. Authorized local refresh (mock), then revalidate");
// Refreshing now would not help: the wait is the problem. The application
// instead issues the credential when the approval completes (at most 4h10m
// from now), so the callback returns a lifetime starting then.
graph.registerRefreshHandler("aws-sts", () => ({ createdAt: { offset: "4h10m" }, ttl: "1h" }), { maxAttempts: 1 });
const result = await graph.refreshAndRevalidate({ workflow });
for (const r of result.refreshed) log(`   ${r.resourceId}: ${r.outcome} (issued after approval)`);
log(`   verdict after revalidation ${result.verdict}`);

const ok = first.report.verdict === "VIOLATION" && result.verdict === "VALID";
process.exitCode = ok ? 0 : 1;
