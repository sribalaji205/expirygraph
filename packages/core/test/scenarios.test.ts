import { describe, expect, it } from "vitest";
import type { ModelInput } from "../src/model/schema.js";
import type { ConsumptionSemantics } from "../src/model/types.js";
import { byRule, min, only, run, T0, videoExample } from "./helpers.js";

const at = (minutes: number) => new Date(T0 + min(minutes)).toISOString();

describe("acceptance scenarios (docs/acceptance-tests.md)", () => {
  it("A1: signed URL bounded by 30m credentials, download starts at 40m → EG003 violation", () => {
    const report = run(videoExample());
    expect(report.verdict).toBe("VIOLATION");
    const f = only(report);
    expect(f.ruleId).toBe("EG003");
    expect(f.code).toBe("DEPENDENCY_EXPIRES_EARLIER");
    expect(f.verdict).toBe("VIOLATION");
    expect(f.resourceId).toBe("input-video");
    expect(f.operationId).toBe("download");
    expect(f.dependencyPath).toEqual(["input-video", "signing-credential"]);
    expect(f.evidence.requiredAt).toBe(at(40));
    expect(f.evidence.effectiveExpiresAt).toBe(at(30));
    expect(f.evidence.ownExpiresAt).toBe(at(60));
    expect(f.evidence.availableLifetimeMs).toBe(min(30));
    expect(f.evidence.requiredLifetimeMs).toBe(min(40));
    expect(f.evidence.deficitMs).toBe(min(10));
    expect(f.remediation.action).toBe("EXTEND_DEPENDENCY_LIFETIME");
    expect(f.message).toContain("signing-credential");
    expect(report.executionOrder).toEqual(["queue-wait", "preprocess", "download"]);
  });

  it("A2: same workflow with 90m credentials → VALID", () => {
    const report = run(videoExample("90m"));
    expect(report.verdict).toBe("VALID");
    expect(report.findings).toEqual([]);
  });

  it("A3: REQUIRED_AT_ISSUE dependency does not bound the URL → VALID", () => {
    const report = run(videoExample("30m", "REQUIRED_AT_ISSUE"));
    expect(report.verdict).toBe("VALID");
  });

  it("A3b: REQUIRED_AT_ISSUE dependency expired before issue → EG003", () => {
    const model: ModelInput = {
      resources: [
        { id: "refresh-token", type: "oauth-refresh", createdAt: T0 - min(120), ttl: "60m" },
        {
          id: "access-token",
          type: "oauth-access",
          createdAt: T0 - min(10),
          ttl: "60m",
          dependencies: [{ id: "refresh-token", relation: "REQUIRED_AT_ISSUE" }],
        },
      ],
      workflow: {
        id: "w",
        operations: [
          { id: "call", maxDuration: "1m", requiredResources: [{ id: "access-token", semantics: "START_ONLY" }] },
        ],
      },
    };
    const report = run(model);
    expect(report.verdict).toBe("VIOLATION");
    // Already invalid at evaluation: EG001 is the most specific, EG003 suppressed into evidence.
    const f = only(report);
    expect(f.ruleId).toBe("EG001");
    expect(f.evidence.suppressedRules).toEqual(["EG003"]);
  });

  it("A4: queue delay exceeds the URL lifetime → EG004", () => {
    const report = run({
      resources: [{ id: "url", type: "s3-presigned-url", ttl: "45m" }],
      workflow: {
        id: "w",
        operations: [
          {
            id: "process",
            queueDelay: { min: "1m", max: "50m" },
            maxDuration: "5m",
            requiredResources: [{ id: "url", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG004");
    expect(f.evidence.queueDelayMs).toBe(min(50));
    expect(f.evidence.deficitMs).toBe(min(5));
    expect(f.remediation.action).toBe("REDUCE_QUEUE_DELAY");
  });

  it("A4b: a 'queue' kind operation on the critical path counts as queue delay", () => {
    const report = run({
      resources: [{ id: "url", type: "s3-presigned-url", ttl: "45m" }],
      workflow: {
        id: "w",
        operations: [
          { id: "sqs-wait", kind: "queue", maxDuration: "40m" },
          {
            id: "process",
            dependsOn: ["sqs-wait"],
            maxDuration: "10m",
            requiredResources: [{ id: "url", semantics: "ENTIRE_EXECUTION" }],
          },
        ],
      },
    });
    expect(only(report).ruleId).toBe("EG004");
  });

  it("A5: retries run past the token's expiry → EG005", () => {
    const report = run({
      resources: [{ id: "token", type: "jwt", ttl: "25m" }],
      workflow: {
        id: "w",
        operations: [
          {
            id: "upload",
            maxDuration: "10m",
            retry: { maxAttempts: 3, backoff: "5m" },
            requiredResources: [{ id: "token", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG005");
    // Third attempt starts at 10 + 5 + 10 + 5 = 30m.
    expect(f.evidence.requiredAt).toBe(at(30));
    expect(f.evidence.retryWindowMs).toBe(min(30));
    expect(f.evidence.attempts).toBe(3);
    expect(f.assumptions.join(" ")).toMatch(/worst case/);
  });

  it("A5b: exponential backoff is capped by max", () => {
    const report = run({
      resources: [{ id: "token", type: "jwt", ttl: "1h" }],
      workflow: {
        id: "w",
        operations: [
          {
            id: "call",
            maxDuration: "1m",
            retry: { maxAttempts: 5, backoff: { initial: "1m", multiplier: 10, max: "5m" } },
            requiredResources: [{ id: "token", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    // backoffs 1, 5, 5, 5 = 16m; 4 failed attempts × 1m = 4m → last start at 20m.
    expect(report.verdict).toBe("VALID");
    expect(report.timeline[0]?.latestEnd).toBe(at(21));
  });

  it("A6: human approval longer than the URL lifetime → EG002 naming the approval", () => {
    const report = run({
      resources: [{ id: "report-url", type: "signed-url", ttl: "24h" }],
      workflow: {
        id: "w",
        operations: [
          { id: "draft", maxDuration: "10m" },
          { id: "manager-approval", kind: "approval", dependsOn: ["draft"], maxDuration: "48h" },
          {
            id: "publish",
            dependsOn: ["manager-approval"],
            maxDuration: "5m",
            requiredResources: [{ id: "report-url", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG002");
    expect(f.message).toMatch(/approval step/);
    expect(f.evidence.approvalDelayMs).toBe(min(48 * 60));
  });

  it("A7: an unbounded step before a consumer → UNKNOWN EG008 naming it", () => {
    const report = run({
      resources: [{ id: "token", type: "jwt", ttl: "1h" }],
      workflow: {
        id: "w",
        operations: [
          { id: "long-job" },
          {
            id: "consume",
            dependsOn: ["long-job"],
            maxDuration: "1m",
            requiredResources: [{ id: "token", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    expect(report.verdict).toBe("UNKNOWN");
    const f = only(report);
    expect(f.ruleId).toBe("EG008");
    expect(f.verdict).toBe("UNKNOWN");
    expect(f.evidence.unboundedOperations).toEqual(["long-job"]);
    expect(report.timeline[0]?.latestEndUnbounded).toBe(true);
  });

  it("A7b: unbounded duration of the consumer itself matters only when the semantics need it", () => {
    const base = (semantics: ConsumptionSemantics): ModelInput => ({
      resources: [{ id: "token", type: "jwt", ttl: "1h" }],
      workflow: { id: "w", operations: [{ id: "stream", requiredResources: [{ id: "token", semantics }] }] },
    });
    expect(run(base("START_ONLY")).verdict).toBe("VALID");
    expect(run(base("ENTIRE_EXECUTION")).verdict).toBe("UNKNOWN");
  });

  it("A8: a resource with no expiry information → UNKNOWN EG002", () => {
    const report = run({
      resources: [{ id: "doc", type: "document-ref" }],
      workflow: {
        id: "w",
        operations: [{ id: "read", maxDuration: "1m", requiredResources: [{ id: "doc", semantics: "START_ONLY" }] }],
      },
    });
    expect(report.verdict).toBe("UNKNOWN");
    const f = only(report);
    expect(f.ruleId).toBe("EG002");
    expect(f.verdict).toBe("UNKNOWN");
    expect(f.remediation.action).toBe("DECLARE_EXPIRY");
  });

  it("A8b: NEVER expiring resources are valid for unbounded work", () => {
    const report = run({
      resources: [{ id: "public-file", type: "url", expiration: "NEVER" }],
      workflow: {
        id: "w",
        operations: [{ id: "read", requiredResources: [{ id: "public-file", semantics: "ENTIRE_EXECUTION" }] }],
      },
    });
    expect(report.verdict).toBe("VALID");
  });

  it("A9: dependency on an undeclared resource → UNKNOWN EG006 only (no duplicate)", () => {
    const report = run({
      resources: [{ id: "url", type: "s3-presigned-url", ttl: "1h", dependencies: ["ghost-credential"] }],
      workflow: {
        id: "w",
        operations: [{ id: "get", maxDuration: "1m", requiredResources: [{ id: "url", semantics: "START_ONLY" }] }],
      },
    });
    expect(report.verdict).toBe("UNKNOWN");
    const f = only(report);
    expect(f.ruleId).toBe("EG006");
    expect(f.evidence.affectedRequirements).toEqual(["get/url"]);
  });

  it("A9b: required resource, operation dependency and checkpoint target that are missing", () => {
    const report = run({
      resources: [],
      workflow: {
        id: "w",
        operations: [
          {
            id: "a",
            dependsOn: ["ghost-op"],
            maxDuration: "1m",
            requiredResources: [{ id: "ghost-res", semantics: "START_ONLY" }],
          },
        ],
        checkpoints: [{ id: "cp", after: "ghost-step", maxResumeDelay: "1h" }],
      },
    });
    const kinds = byRule(report, "EG006").map((f) => f.dependencyPath.join("→"));
    expect(kinds.sort()).toEqual(["a→ghost-op", "a→ghost-res", "cp→ghost-step"]);
  });

  it("A10: resource and operation cycles → EG007 each, with ids", () => {
    const report = run({
      resources: [
        { id: "a", type: "x", ttl: "1h", dependencies: ["b"] },
        { id: "b", type: "x", ttl: "1h", dependencies: ["a"] },
      ],
      workflow: {
        id: "w",
        operations: [
          { id: "s1", dependsOn: ["s2"], maxDuration: "1m" },
          { id: "s2", dependsOn: ["s1"], maxDuration: "1m", requiredResources: [{ id: "a", semantics: "START_ONLY" }] },
          { id: "ok", maxDuration: "1m", requiredResources: [{ id: "a", semantics: "START_ONLY" }] },
        ],
      },
    });
    expect(report.verdict).toBe("VIOLATION");
    const cycles = byRule(report, "EG007");
    expect(cycles).toHaveLength(2);
    expect(cycles.map((c) => c.evidence.graph).sort()).toEqual(["operation", "resource"]);
    // The unknown expiry of "a" is explained by the cycle, not repeated as EG002.
    expect(byRule(report, "EG002")).toEqual([]);
    expect(report.findings).toHaveLength(2);
  });

  it("A11: consumption semantics change the verdict for the same timing", () => {
    const model = (req: Record<string, unknown>): ModelInput => ({
      resources: [{ id: "r", type: "x", ttl: "10m" }],
      workflow: {
        id: "w",
        operations: [{ id: "op", maxDuration: "20m", requiredResources: [{ id: "r", ...req } as never] }],
      },
    });
    expect(run(model({ semantics: "START_ONLY" })).verdict).toBe("VALID");
    expect(run(model({ semantics: "ENTIRE_EXECUTION" })).verdict).toBe("VIOLATION");
    expect(run(model({ semantics: "AT_CONSUMPTION", consumptionAt: "5m" })).verdict).toBe("VALID");
    expect(run(model({ semantics: "AT_CONSUMPTION", consumptionAt: "15m" })).verdict).toBe("VIOLATION");
    expect(run(model({ semantics: "REPEATED_ACCESS", accessOffsets: ["0m", "9m"] })).verdict).toBe("VALID");
    expect(run(model({ semantics: "REPEATED_ACCESS", accessOffsets: ["0m", "12m"] })).verdict).toBe("VIOLATION");
    // Interval 6m within 20m: accesses at 0, 6, 12, 18 → last at 18m.
    const interval = run(model({ semantics: "REPEATED_ACCESS", accessInterval: "6m" }));
    expect(interval.findings[0]?.evidence.requiredAt).toBe(at(18));
  });

  it("A11b: undeclared semantics default to ENTIRE_EXECUTION and say so", () => {
    const report = run({
      resources: [{ id: "r", type: "x", ttl: "10m" }],
      workflow: { id: "w", operations: [{ id: "op", maxDuration: "20m", requiredResources: ["r"] }] },
    });
    const f = only(report);
    expect(f.evidence.semantics).toBe("ENTIRE_EXECUTION");
    expect(f.assumptions.join(" ")).toMatch(/ENTIRE_EXECUTION was assumed/);
  });

  it("A12: exact boundary — needed at the expiry instant is a violation with deficit 0", () => {
    const model = (ttl: string): ModelInput => ({
      resources: [{ id: "r", type: "x", ttl }],
      workflow: {
        id: "w",
        operations: [{ id: "op", maxDuration: "10m", requiredResources: [{ id: "r", semantics: "ENTIRE_EXECUTION" }] }],
      },
    });
    const exact = run(model("10m"));
    expect(exact.verdict).toBe("VIOLATION");
    expect(exact.findings[0]?.evidence.deficitMs).toBe(0);
    expect(exact.findings[0]?.message).toMatch(/exactly at the instant/);
    expect(run(model("600001ms")).verdict).toBe("VALID");
  });

  it("A13: clock-skew tolerance and safety buffer reduce the margin", () => {
    const model = (options: ModelInput["options"], buffer?: string): ModelInput => ({
      resources: [{ id: "r", type: "x", ttl: "11m" }],
      workflow: {
        id: "w",
        operations: [
          {
            id: "op",
            maxDuration: "10m",
            ...(buffer ? { safetyBuffer: buffer } : {}),
            requiredResources: [{ id: "r", semantics: "ENTIRE_EXECUTION" }],
          },
        ],
      },
      ...(options ? { options } : {}),
    });
    expect(run(model(undefined)).verdict).toBe("VALID");
    expect(run(model({ clockSkewTolerance: "2m" })).verdict).toBe("VIOLATION");
    expect(run(model({ defaultSafetyBuffer: "1m" })).verdict).toBe("VIOLATION");
    expect(run(model({ defaultSafetyBuffer: "1m" }, "30s")).verdict).toBe("VALID");
    const f = run(model({ clockSkewTolerance: "2m" })).findings[0];
    expect(f?.evidence.clockSkewToleranceMs).toBe(min(2));
    expect(f?.evidence.deficitMs).toBe(min(1));
  });

  it("A14: parallel branches join on the slower branch", () => {
    const report = run({
      resources: [{ id: "r", type: "x", ttl: "25m" }],
      workflow: {
        id: "w",
        operations: [
          { id: "fast", maxDuration: "5m" },
          { id: "slow", maxDuration: "30m" },
          {
            id: "join",
            dependsOn: ["fast", "slow"],
            maxDuration: "1m",
            requiredResources: [{ id: "r", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    const f = only(report);
    expect(f.evidence.requiredAt).toBe(at(30));
    expect(f.evidence.operationPath).toEqual(["slow", "join"]);
    expect(report.timeline.find((t) => t.id === "join")?.earliestStart).toBe(at(0));
  });

  it("A15: conditional branch lowers earliest start, raises latest start, and is stated", () => {
    const report = run({
      resources: [{ id: "r", type: "x", ttl: "20m" }],
      workflow: {
        id: "w",
        operations: [
          { id: "base", minDuration: "2m", maxDuration: "5m" },
          { id: "manual-review", condition: "high-risk", dependsOn: ["base"], minDuration: "10m", maxDuration: "30m" },
          {
            id: "finish",
            dependsOn: ["base", "manual-review"],
            maxDuration: "1m",
            requiredResources: [{ id: "r", semantics: "START_ONLY" }],
          },
          {
            id: "branch-op",
            condition: "high-risk",
            dependsOn: ["base"],
            maxDuration: "1m",
            requiredResources: [{ id: "r", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    const finish = report.timeline.find((t) => t.id === "finish");
    expect(finish?.earliestStart).toBe(at(2)); // review skipped
    expect(finish?.latestStart).toBe(at(35)); // review taken
    const f = byRule(report, "EG002").find((x) => x.operationId === "finish");
    expect(f?.verdict).toBe("VIOLATION");
    expect(report.findings.find((x) => x.operationId === "branch-op")).toBeUndefined();
    // A finding on a conditional operation states the branch.
    const cond = run({
      resources: [{ id: "r", type: "x", ttl: "1m" }],
      workflow: {
        id: "w",
        operations: [
          {
            id: "c",
            condition: "rare",
            maxDuration: "5m",
            requiredResources: [{ id: "r", semantics: "ENTIRE_EXECUTION" }],
          },
        ],
      },
    });
    expect(cond.findings[0]?.assumptions.join(" ")).toMatch(/branch "rare"/);
  });

  it("A16: a checkpoint resume delay makes a later step miss its token → EG009", () => {
    const report = run({
      resources: [{ id: "doc-url", type: "signed-url", ttl: "2h" }],
      workflow: {
        id: "agent-run",
        operations: [
          { id: "plan", maxDuration: "5m" },
          {
            id: "summarize",
            dependsOn: ["plan"],
            maxDuration: "5m",
            requiredResources: [{ id: "doc-url", semantics: "START_ONLY" }],
          },
        ],
        checkpoints: [{ id: "overnight", after: "plan", maxResumeDelay: "12h" }],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG009");
    expect(f.evidence.checkpointDelayMs).toBe(min(12 * 60));
    expect(f.remediation.action).toBe("REVALIDATE_AFTER_RESUME");
  });

  it("A16b: an unbounded resume delay is UNKNOWN and names the checkpoint", () => {
    const report = run({
      resources: [{ id: "doc-url", type: "signed-url", ttl: "2h" }],
      workflow: {
        id: "agent-run",
        operations: [
          { id: "plan", maxDuration: "5m" },
          {
            id: "summarize",
            dependsOn: ["plan"],
            maxDuration: "5m",
            requiredResources: [{ id: "doc-url", semantics: "START_ONLY" }],
          },
        ],
        checkpoints: [{ id: "wait-for-user", after: "plan", maxResumeDelay: "unbounded" }],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG008");
    expect(f.evidence.unboundedOperations).toEqual(["checkpoint:wait-for-user"]);
  });

  it("A18: a resource already expired at evaluation → EG001", () => {
    const report = run({
      resources: [{ id: "token", type: "jwt", expiresAt: at(-5) }],
      workflow: {
        id: "w",
        operations: [{ id: "call", maxDuration: "1m", requiredResources: [{ id: "token", semantics: "START_ONLY" }] }],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG001");
    expect(f.evidence.availableLifetimeMs).toBe(-min(5));
  });

  it("A18b: refreshable resources get a REFRESH_RESOURCE recommendation", () => {
    const report = run({
      resources: [{ id: "token", type: "jwt", ttl: "5m", refresh: { refreshable: true } }],
      workflow: {
        id: "w",
        operations: [
          { id: "call", maxDuration: "10m", requiredResources: [{ id: "token", semantics: "ENTIRE_EXECUTION" }] },
        ],
      },
    });
    expect(only(report).remediation.action).toBe("REFRESH_RESOURCE");
  });

  it("A19: invalid contracts → EG010", () => {
    const report = run({
      resources: [
        { id: "bad-dates", type: "x", createdAt: at(10), expiresAt: at(5) },
        { id: "r", type: "x", ttl: "1h" },
      ],
      workflow: {
        id: "w",
        operations: [
          { id: "op", maxDuration: "10m", requiredResources: [{ id: "r", semantics: "AT_CONSUMPTION" }] },
          {
            id: "op2",
            maxDuration: "10m",
            requiredResources: [{ id: "r", semantics: "AT_CONSUMPTION", consumptionAt: "11m" }],
          },
        ],
      },
    });
    const eg010 = byRule(report, "EG010");
    expect(eg010).toHaveLength(3);
    expect(eg010.map((f) => f.message).join(" ")).toMatch(/expires at or before it is created/);
    expect(report.verdict).toBe("VIOLATION");
  });

  it("A19b: conflicting expiresAt and ttl use the earlier instant and warn", () => {
    const report = run({
      resources: [{ id: "r", type: "x", createdAt: at(0), ttl: "30m", expiresAt: at(60) }],
      workflow: {
        id: "w",
        operations: [{ id: "op", maxDuration: "40m", requiredResources: [{ id: "r", semantics: "ENTIRE_EXECUTION" }] }],
      },
    });
    expect(report.resources[0]?.effectiveExpiresAt).toBe(at(30));
    expect(byRule(report, "EG010")[0]?.verdict).toBe("UNKNOWN");
    expect(byRule(report, "EG002")).toHaveLength(1);
  });

  it("A20: a scheduled job at +2h using credentials created at t0 with 1h TTL → violation", () => {
    const report = run({
      resources: [{ id: "creds", type: "aws-sts", createdAt: at(0), ttl: "1h" }],
      workflow: {
        id: "nightly",
        operations: [
          {
            id: "export",
            kind: "schedule",
            earliestStart: "2h",
            latestStart: "2h",
            maxDuration: "10m",
            requiredResources: [{ id: "creds", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG002");
    expect(f.evidence.requiredAt).toBe(at(120));
    expect(f.evidence.deficitMs).toBe(min(60));
  });

  it("multi-level dependency chains propagate (url → session → role)", () => {
    const report = run({
      resources: [
        { id: "role", type: "aws-role-session", ttl: "15m" },
        { id: "session", type: "aws-sts", ttl: "1h", dependencies: ["role"] },
        { id: "url", type: "s3-presigned-url", ttl: "7d", dependencies: ["session"] },
      ],
      workflow: {
        id: "w",
        operations: [
          {
            id: "get",
            latestStart: "20m",
            earliestStart: "20m",
            maxDuration: "1m",
            requiredResources: [{ id: "url", semantics: "START_ONLY" }],
          },
        ],
      },
    });
    const f = only(report);
    expect(f.ruleId).toBe("EG003");
    expect(f.dependencyPath).toEqual(["url", "session", "role"]);
    expect(f.assumptions.join(" ")).toMatch(/BOUNDED_BY relation was assumed/);
  });

  it("INFORMATIONAL dependencies never bound", () => {
    const report = run({
      resources: [
        { id: "doc", type: "document", ttl: "1m" },
        { id: "cache", type: "redis-key", ttl: "1h", dependencies: [{ id: "doc", relation: "INFORMATIONAL" }] },
      ],
      workflow: {
        id: "w",
        operations: [
          { id: "read", maxDuration: "30m", requiredResources: [{ id: "cache", semantics: "ENTIRE_EXECUTION" }] },
        ],
      },
    });
    expect(report.verdict).toBe("VALID");
  });

  it("is deterministic: same input and clock give identical output", () => {
    const a = JSON.stringify(run(videoExample()));
    const b = JSON.stringify(run(videoExample()));
    expect(a).toBe(b);
  });
});
