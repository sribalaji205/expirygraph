import { describe, expect, it } from "vitest";
import {
  adapterSuccess,
  adapterUnknown,
  ExpiryGraph,
  type ExpiryGraphEvent,
  explicitExpiryAdapter,
  InputValidationError,
  ManualClock,
  type OperationSpec,
  type ResourceAdapter,
  type Rule,
  type WorkflowSpec,
} from "../src/index.js";

const M = 60_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");

function setup() {
  const clock = new ManualClock(T0);
  const graph = new ExpiryGraph({ clock });
  return { clock, graph };
}

const download = (semantics: "START_ONLY" | "ENTIRE_EXECUTION" = "START_ONLY"): OperationSpec => ({
  id: "download",
  maxDuration: "10m",
  requiredResources: [{ id: "url", semantics }],
});

const videoWorkflow: WorkflowSpec = {
  id: "video",
  operations: [
    { id: "queue", kind: "queue", maxDuration: "25m" },
    { id: "prep", dependsOn: ["queue"], maxDuration: "15m" },
    {
      id: "download",
      dependsOn: ["prep"],
      maxDuration: "5m",
      requiredResources: [{ id: "url", semantics: "START_ONLY" }],
    },
  ],
};

describe("resource lifecycle", () => {
  it("registers, updates and removes resources, anchoring ttl at registration", () => {
    const { clock, graph } = setup();
    graph.registerResource({ id: "url", type: "signed-url", ttl: "30m" });
    clock.advance(10 * M);
    expect(graph.remainingLifetime("url").remainingMs).toBe(20 * M);
    graph.updateResource("url", { ttl: "60m" });
    expect(graph.remainingLifetime("url").remainingMs).toBe(50 * M);
    expect(graph.listResources().map((r) => r.id)).toEqual(["url"]);
    expect(graph.removeResource("url")).toBe(true);
    expect(graph.removeResource("url")).toBe(false);
    expect(graph.getResource("url")).toBeUndefined();
  });

  it("refuses duplicate ids and unknown ids", () => {
    const { graph } = setup();
    graph.registerResource({ id: "a", type: "t", ttl: "1m" });
    expect(() => graph.registerResource({ id: "a", type: "t", ttl: "1m" })).toThrow(InputValidationError);
    expect(() => graph.updateResource("missing", { ttl: "1m" })).toThrow(InputValidationError);
    expect(() => graph.remainingLifetime("missing")).toThrow(InputValidationError);
  });

  it("reports remaining lifetime through BOUNDED_BY dependencies", () => {
    const { graph } = setup();
    graph.registerResource({ id: "cred", type: "aws-sts", ttl: "30m" });
    graph.registerResource({ id: "url", type: "signed-url", ttl: "60m", dependencies: ["cred"] });
    const r = graph.remainingLifetime("url");
    expect(r.remainingMs).toBe(30 * M);
    expect(r.boundBy).toEqual(["url", "cred"]);
    expect(r.effectiveExpiresAt).toBe("2026-01-01T00:30:00.000Z");
  });

  it("returns null remaining for unknown and never-expiring resources", () => {
    const { graph } = setup();
    graph.registerResource({ id: "u", type: "t" });
    graph.registerResource({ id: "n", type: "t", expiration: "NEVER" });
    expect(graph.remainingLifetime("u")).toMatchObject({ status: "unknown", remainingMs: null, expired: false });
    expect(graph.remainingLifetime("n")).toMatchObject({ status: "never", remainingMs: null, expired: false });
  });
});

describe("explicit consumption semantics", () => {
  it("rejects requirements without semantics (no silent default)", () => {
    const { graph } = setup();
    graph.registerResource({ id: "url", type: "t", ttl: "1h" });
    const bare = { id: "op", requiredResources: ["url"] } as unknown as OperationSpec;
    expect(() => graph.validateOperation(bare)).toThrow(/explicit semantics/);
    const missing = { id: "op", requiredResources: [{ id: "url" }] } as unknown as OperationSpec;
    expect(() => graph.validateOperation(missing)).toThrow(/explicit semantics/);
    const wrong = { id: "op", requiredResources: [{ id: "url", semantics: "SOMETIMES" }] } as unknown as OperationSpec;
    expect(() => graph.validateOperation(wrong)).toThrow(/must be one of/);
  });

  it("semantics change the verdict: START_ONLY passes where ENTIRE_EXECUTION fails", () => {
    const { graph } = setup();
    graph.registerResource({ id: "url", type: "t", ttl: "5m" });
    expect(graph.validateOperation(download("START_ONLY")).report.verdict).toBe("VALID");
    const entire = graph.validateOperation(download("ENTIRE_EXECUTION")).report;
    expect(entire.verdict).toBe("VIOLATION");
    expect(entire.findings[0]?.ruleId).toBe("EG002");
  });
});

describe("validation", () => {
  it("detects the dependency-bounded signed URL (spec example)", () => {
    const { graph } = setup();
    graph.registerResource({ id: "cred", type: "aws-sts", ttl: "30m" });
    graph.registerResource({ id: "url", type: "s3-presigned-url", ttl: "60m", dependencies: ["cred"] });
    const { report } = graph.validateWorkflow(videoWorkflow);
    expect(report.verdict).toBe("VIOLATION");
    expect(report.findings[0]).toMatchObject({ ruleId: "EG003", resourceId: "url", operationId: "download" });
    expect(report.findings[0]?.evidence.deficitMs).toBe(10 * M);
  });

  it("missing resources give EG006 (UNKNOWN), never VALID", () => {
    const { graph } = setup();
    const { report } = graph.validateOperation(download());
    expect(report.verdict).toBe("UNKNOWN");
    expect(report.findings[0]?.ruleId).toBe("EG006");
  });

  it("only evaluates resources the target needs (unrelated cycles do not leak in)", () => {
    const { graph } = setup();
    graph.registerResource({ id: "x", type: "t", ttl: "1h", dependencies: ["y"] });
    graph.registerResource({ id: "y", type: "t", ttl: "1h", dependencies: ["x"] });
    graph.registerResource({ id: "url", type: "t", ttl: "1h" });
    expect(graph.validateOperation(download()).report.verdict).toBe("VALID");
  });

  it("respects an explicit startAt", () => {
    const { graph } = setup();
    graph.registerResource({ id: "url", type: "t", ttl: "30m" });
    expect(graph.validateOperation(download(), { startAt: T0 + 31 * M }).report.verdict).toBe("VIOLATION");
    expect(graph.validateOperation(download(), { startAt: T0 + 29 * M }).report.verdict).toBe("VALID");
  });
});

describe("checkpoints", () => {
  it("flags a stale captured resource at resume (EG009) and passes when fresh", () => {
    const { clock, graph } = setup();
    graph.registerResource({ id: "doc", type: "signed-url", ttl: "15m" });
    const spec = {
      id: "cp-1",
      resources: ["doc"],
      remaining: [
        { id: "summarize", maxDuration: "2m", requiredResources: [{ id: "doc", semantics: "START_ONLY" as const }] },
      ],
    };
    expect(graph.validateCheckpoint(spec).report.verdict).toBe("VALID");
    clock.advance(20 * M);
    const { report } = graph.validateCheckpoint(spec);
    expect(report.verdict).toBe("VIOLATION");
    expect(report.findings.map((f) => f.ruleId)).toContain("EG009");
  });

  it("refuses checkpoints that captured unregistered resources", () => {
    const { graph } = setup();
    expect(() => graph.validateCheckpoint({ id: "cp", resources: ["ghost"] })).toThrow(/unregistered/);
  });
});

describe("events", () => {
  it("delivers typed events synchronously and supports filters and unsubscribe", () => {
    const { graph } = setup();
    const all: ExpiryGraphEvent[] = [];
    const onlyValidation: ExpiryGraphEvent[] = [];
    const unsubscribe = graph.subscribe((e) => all.push(e));
    graph.subscribe((e) => onlyValidation.push(e), ["validation.completed"]);
    graph.registerResource({ id: "url", type: "t", ttl: "1h" });
    expect(all).toEqual([{ type: "resource.registered", resourceId: "url", version: 1 }]);
    graph.validateOperation(download());
    expect(onlyValidation).toHaveLength(1);
    expect(onlyValidation[0]).toMatchObject({
      type: "validation.completed",
      target: "operation",
      verdict: "VALID",
      cached: false,
    });
    unsubscribe();
    graph.removeResource("url");
    expect(all.map((e) => e.type)).toEqual(["resource.registered", "validation.completed"]);
    expect(onlyValidation).toHaveLength(1);
  });

  it("a throwing listener propagates after the state change is applied", () => {
    const { graph } = setup();
    graph.subscribe(() => {
      throw new Error("listener failed");
    });
    expect(() => graph.registerResource({ id: "a", type: "t", ttl: "1m" })).toThrow("listener failed");
    expect(graph.getResource("a")).toBeDefined();
  });
});

describe("custom rules", () => {
  const noLongQueues: Rule = {
    id: "X001",
    code: "QUEUE_TOO_LONG",
    title: "Queue longer than 20 minutes",
    description: "Team policy: queues must be under 20 minutes.",
    priority: 200,
    evaluate: (ctx) =>
      ctx.model.workflow.operations
        .filter((o) => o.kind === "queue" && o.maxDurationMs > 20 * M)
        .map((o) => ({
          dedupeKey: `X001:${o.id}`,
          severity: "warning" as const,
          verdict: "VIOLATION" as const,
          operationId: o.id,
          message: `Queue "${o.id}" may exceed 20 minutes.`,
          dependencyPath: [],
          evidence: {},
          assumptions: [],
          remediation: { action: "REDUCE_QUEUE_DELAY" as const, description: "Shorten the queue." },
        })),
  };

  it("runs registered rules and refuses duplicate ids", () => {
    const { graph } = setup();
    graph.registerResource({ id: "url", type: "t", ttl: "2h" });
    graph.registerRule(noLongQueues);
    expect(() => graph.registerRule(noLongQueues)).toThrow(/already registered/);
    const { report } = graph.validateWorkflow(videoWorkflow);
    expect(report.findings.map((f) => f.ruleId)).toEqual(["X001"]);
  });
});

describe("adapters", () => {
  it("registers from the explicit adapter and records provenance", async () => {
    const { graph } = setup();
    graph.registerAdapter(explicitExpiryAdapter);
    const { resource, result } = await graph.registerFromAdapter("explicit", "url", { type: "signed-url", ttl: "30m" });
    expect(result.status).toBe("OK");
    expect(resource.provenance).toEqual({ source: "adapter", detail: "explicit; not verified" });
    expect(graph.remainingLifetime("url").remainingMs).toBe(30 * M);
  });

  it("UNKNOWN adapter results register an UNKNOWN expiry, so validation says UNKNOWN", async () => {
    const { graph } = setup();
    graph.registerAdapter(explicitExpiryAdapter);
    const { result } = await graph.registerFromAdapter("explicit", "url", { type: "signed-url" });
    expect(result).toMatchObject({ status: "UNKNOWN" });
    expect(graph.getResource("url")?.expiration).toBe("UNKNOWN");
    expect(graph.validateOperation(download()).report.verdict).toBe("UNKNOWN");
  });

  it("a throwing adapter becomes UNKNOWN; unknown adapter names and duplicates are refused", async () => {
    const { graph } = setup();
    const broken: ResourceAdapter<unknown> = {
      name: "broken",
      resourceTypes: ["t"],
      extract: () => {
        throw new Error("boom");
      },
    };
    graph.registerAdapter(broken);
    expect(() => graph.registerAdapter(broken)).toThrow(/already registered/);
    const { result, resource } = await graph.registerFromAdapter("broken", "x", {});
    expect(result.status).toBe("UNKNOWN");
    expect(resource.type).toBe("t");
    await expect(graph.registerFromAdapter("nope", "x", {})).rejects.toThrow(/not registered/);
  });

  it("refuses an adapter result that leaks a secret", async () => {
    const { graph } = setup();
    graph.registerAdapter<unknown>({
      name: "leaky",
      resourceTypes: ["t"],
      extract: (_i, ctx) =>
        adapterSuccess({
          id: ctx.resourceId,
          type: "t",
          ttl: "1m",
          provenance: { source: "adapter", detail: "https://b.example/o?X-Amz-Signature=abc" },
        }),
    });
    await expect(graph.registerFromAdapter("leaky", "x", {})).rejects.toThrow(/secret-looking/);
    expect(graph.getResource("x")).toBeUndefined();
  });

  it("applies overrides such as dependencies", async () => {
    const { graph } = setup();
    graph.registerAdapter<unknown>({
      name: "fixed",
      resourceTypes: ["signed-url"],
      extract: (_i, ctx) => adapterSuccess({ id: ctx.resourceId, type: "signed-url", ttl: "60m" }),
    });
    graph.registerResource({ id: "cred", type: "aws-sts", ttl: "30m" });
    await graph.registerFromAdapter("fixed", "url", {}, { dependencies: [{ id: "cred", relation: "BOUNDED_BY" }] });
    expect(graph.remainingLifetime("url").remainingMs).toBe(30 * M);
    expect(adapterUnknown("x").status).toBe("UNKNOWN");
  });
});
