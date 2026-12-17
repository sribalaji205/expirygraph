import { type ValidationReport, validateWorkflow } from "../src/engine/validate.js";
import type { ModelInput } from "../src/model/schema.js";
import type { Finding } from "../src/model/types.js";
import { fixedClock } from "../src/time/clock.js";
import { MS_PER_MINUTE } from "../src/time/duration.js";

/** Fixed evaluation instant used by every test: 2026-01-01T00:00:00Z. */
export const T0 = Date.UTC(2026, 0, 1, 0, 0, 0);
export const clock = fixedClock(T0);
export const min = (n: number) => n * MS_PER_MINUTE;

export function run(model: ModelInput, now = T0): ValidationReport {
  return validateWorkflow(model, { clock: fixedClock(now) });
}

export function byRule(report: ValidationReport, ruleId: string): Finding[] {
  return report.findings.filter((f) => f.ruleId === ruleId);
}

export function only(report: ValidationReport): Finding {
  if (report.findings.length !== 1) {
    throw new Error(
      `Expected exactly one finding, got ${report.findings.length}: ${report.findings.map((f) => `${f.ruleId} ${f.message}`).join(" | ")}`,
    );
  }
  return report.findings[0] as Finding;
}

/** The spec's video-processing example (section 10). */
export function videoExample(credentialTtl = "30m", relation?: "BOUNDED_BY" | "REQUIRED_AT_ISSUE"): ModelInput {
  return {
    version: 1,
    resources: [
      { id: "signing-credential", type: "aws-sts", ttl: credentialTtl },
      {
        id: "input-video",
        type: "s3-presigned-url",
        ttl: "60m",
        dependencies: [relation ? { id: "signing-credential", relation } : "signing-credential"],
      },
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
  };
}
