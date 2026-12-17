// Imports the built package with plain Node (no TS tooling) and runs the
// specification's video-processing example. Used to verify the published
// entry point and to capture the sample output shown in the README.
import { fixedClock, validateWorkflow } from "../packages/core/dist/index.js";

const report = validateWorkflow(
  {
    version: 1,
    resources: [
      { id: "signing-credential", type: "aws-sts", ttl: "30m" },
      { id: "input-video", type: "s3-presigned-url", ttl: "60m", dependencies: ["signing-credential"] },
    ],
    workflow: {
      id: "video-processing",
      operations: [
        { id: "queue-wait", maxDuration: "25m" },
        { id: "preprocess", dependsOn: ["queue-wait"], maxDuration: "15m" },
        {
          id: "download",
          dependsOn: ["preprocess"],
          maxDuration: "10m",
          requiredResources: [{ id: "input-video", semantics: "START_ONLY" }],
        },
      ],
    },
  },
  { clock: fixedClock(Date.parse("2026-01-01T00:00:00Z")) },
);
console.log(JSON.stringify({ verdict: report.verdict, summary: report.summary, findings: report.findings }, null, 2));
process.exit(report.verdict === "VIOLATION" ? 0 : 1);
