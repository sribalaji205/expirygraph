// Example D: a producer agent hands a resource to a consumer agent. Only
// lifetime metadata crosses the boundary, never the signed URL itself; the
// consumer validates its own plan before accepting the work.
//   node examples/agents/d-multi-agent.ts

import { ExpiryGraph, fixedClock, type WorkflowSpec } from "@expirygraph/sdk";

const START = Date.parse("2026-01-01T09:00:00Z");
const clock = fixedClock(START);
const log = (line = "") => process.stdout.write(`${line}\n`);

/** What the producer sends: an opaque handle plus lifetime metadata. */
interface Handoff {
  readonly resource: { readonly id: string; readonly type: string; readonly createdAt: string; readonly ttl: string };
}

// Producer agent: creates a presigned upload URL (kept to itself) and
// publishes only its metadata.
function produce(ttl: string): Handoff {
  return {
    resource: { id: "dataset-url", type: "s3-presigned-url", createdAt: new Date(clock.now()).toISOString(), ttl },
  };
}

// Consumer agent: queues the job, then streams the dataset for up to 20m.
const consumerPlan: WorkflowSpec = {
  id: "consumer-agent",
  operations: [
    { id: "queue", kind: "queue", maxDuration: "10m" },
    {
      id: "stream-dataset",
      dependsOn: ["queue"],
      maxDuration: "20m",
      requiredResources: [{ id: "dataset-url", semantics: "ENTIRE_EXECUTION" }],
    },
  ],
};

function consumerCheck(handoff: Handoff) {
  const graph = new ExpiryGraph({ clock });
  graph.registerResource(handoff.resource);
  return graph.validateWorkflow(consumerPlan);
}

log("1. Without lifetime validation");
log("   the producer signs a 15m URL; the consumer starts streaming at +10m for 20m -> fails mid-stream at +15m");

log("\n2. Producer hands over metadata only");
const handoff = produce("15m");
log(`   handoff: ${JSON.stringify(handoff)}`);

log("\n3. Consumer validates its plan before accepting");
const first = consumerCheck(handoff);
const finding = first.report.findings.find((f) => f.verdict === "VIOLATION");
log(`   verdict ${first.report.verdict}`);
if (finding) log(`   ${finding.ruleId} ${finding.code}: deficit ${(finding.evidence.deficitMs ?? 0) / 60_000}m`);

log("\n4. Authorized refresh (mock): consumer asks the producer to re-issue, then revalidates");
const required = Math.ceil(((finding?.evidence.requiredLifetimeMs ?? 0) + 5 * 60_000) / 60_000);
const reissued = produce(`${required}m`);
log(`   producer re-issued with ttl ${reissued.resource.ttl}`);
const second = consumerCheck(reissued);
log(`   verdict after revalidation ${second.report.verdict}`);

const ok = first.report.verdict === "VIOLATION" && second.report.verdict === "VALID";
process.exitCode = ok ? 0 : 1;
