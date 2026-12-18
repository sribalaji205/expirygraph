// A video worker that downloads an S3 object through a presigned URL after a
// queue wait and preprocessing. Runs with plain Node (type stripping) after
// `bun run build`:  node examples/sdk-worker/main.ts
//
// Everything is local and deterministic: a manual clock, synthetic URLs
// (AWS's documented example key id, no real credentials) and mock
// "re-signing" callbacks. Nothing touches the network.

import { awsTemporaryCredentialsAdapter, s3PresignedUrlAdapter } from "@expirygraph/adapter-aws";
import { ExpiryGraph, ManualClock, type WorkflowSpec } from "@expirygraph/sdk";

const MINUTE = 60_000;
const START = Date.parse("2026-01-01T09:00:00Z");
const clock = new ManualClock(START);

/** Synthetic SigV4 presigned URL, signed now with temporary credentials, valid for `seconds`. */
function presign(at: number, seconds: number): string {
  const d = new Date(at)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const q = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `AKIAIOSFODNN7EXAMPLE/${d.slice(0, 8)}/eu-west-1/s3/aws4_request`,
    "X-Amz-Date": d,
    "X-Amz-Expires": String(seconds),
    "X-Amz-Security-Token": "example-session-token",
    "X-Amz-SignedHeaders": "host",
    "X-Amz-Signature": "0".repeat(64),
  });
  return `https://example-bucket.s3.eu-west-1.amazonaws.com/input.mp4?${q}`;
}

const workflow: WorkflowSpec = {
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
};

const log = (line = "") => process.stdout.write(`${line}\n`);

// 1. Without lifetime validation -------------------------------------------
// The URL says it is valid for 60 minutes, but the credentials that signed it
// last 30. The download starts at minute 40, so it fails in production.
log("1. Without lifetime validation");
log("   download starts at +40m; the signing credentials expired at +30m -> HTTP 403 in production");

// 2. Register metadata (never the URL or keys) ------------------------------
const graph = new ExpiryGraph({ clock });
graph.registerAdapter(awsTemporaryCredentialsAdapter);
graph.registerAdapter(s3PresignedUrlAdapter);
const events: string[] = [];
graph.subscribe((e) => events.push(e.type));

await graph.registerFromAdapter("aws-temporary-credentials", "signing-credential", {
  Expiration: new Date(START + 30 * MINUTE),
});
await graph.registerFromAdapter("aws-s3-presigned-url", "input-video", {
  url: presign(START, 3600),
  options: { signingCredentialId: "signing-credential" },
});
log("\n2. Registered metadata for signing-credential and input-video");
log(
  `   input-video remaining: ${(graph.remainingLifetime("input-video").remainingMs ?? 0) / MINUTE}m (bounded by the credentials)`,
);

// 3. Validate the plan -------------------------------------------------------
const first = graph.validateWorkflow(workflow);
const finding = first.report.findings[0];
log("\n3. Validate the plan");
log(`   verdict ${first.report.verdict}`);
if (finding) {
  log(`   ${finding.ruleId} ${finding.code}: deficit ${(finding.evidence.deficitMs ?? 0) / MINUTE}m`);
  log(`   recommendation ${finding.remediation.action}`);
}

// 4. Authorized local refresh (mock), then revalidate ----------------------
// The application decides what may be refreshed by registering callbacks.
// Here they simulate fetching new credentials and re-signing the URL.
graph.registerRefreshHandler("aws-sts", () => ({ expiresAt: clock.now() + 120 * MINUTE }), { maxAttempts: 1 });
graph.registerRefreshHandler("s3-presigned-url", () => ({ createdAt: clock.now(), ttl: "1h" }), { maxAttempts: 1 });

const result = await graph.refreshAndRevalidate({ workflow });
log("\n4. Refresh through application callbacks, then revalidate");
for (const r of result.refreshed) log(`   ${r.resourceId}: ${r.outcome}`);
log(`   verdict after revalidation ${result.verdict}`);
log(`\nEvents: ${[...new Set(events)].join(", ")}`);
log(`SDK state: ${JSON.stringify(graph)}`);

const ok = first.report.verdict === "VIOLATION" && finding?.ruleId === "EG003" && result.verdict === "VALID";
process.exitCode = ok ? 0 : 1;
