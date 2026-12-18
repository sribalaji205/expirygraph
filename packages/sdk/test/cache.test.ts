import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ExpiryGraph, ManualClock, type OperationSpec, type WorkflowSpec } from "../src/index.js";

const M = 60_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");

const op: OperationSpec = {
  id: "use",
  maxDuration: "10m",
  requiredResources: [{ id: "r", semantics: "ENTIRE_EXECUTION" }],
};

describe("verdict cache", () => {
  it("reuses a result until the next time boundary, then re-evaluates", () => {
    const clock = new ManualClock(T0);
    const graph = new ExpiryGraph({ clock });
    graph.registerResource({ id: "r", type: "t", ttl: "30m" });
    const first = graph.validateOperation(op);
    expect(first).toMatchObject({ cached: false, validUntil: "2026-01-01T00:20:00.000Z" });
    expect(first.report.verdict).toBe("VALID");

    clock.advance(19 * M);
    expect(graph.validateOperation(op).cached).toBe(true);

    clock.advance(1 * M); // now == boundary: the 10-minute operation would end at the 30-minute expiry
    const after = graph.validateOperation(op);
    expect(after.cached).toBe(false);
    expect(after.report.verdict).toBe("VIOLATION");
  });

  it("invalidates on metadata change", () => {
    const clock = new ManualClock(T0);
    const graph = new ExpiryGraph({ clock });
    graph.registerResource({ id: "r", type: "t", ttl: "30m" });
    graph.validateOperation(op);
    graph.updateResource("r", { ttl: "5m" });
    const r = graph.validateOperation(op);
    expect(r.cached).toBe(false);
    expect(r.report.verdict).toBe("VIOLATION");
  });

  it("invalidates when a dependency changes, but not for unrelated resources", () => {
    const clock = new ManualClock(T0);
    const graph = new ExpiryGraph({ clock });
    graph.registerResource({ id: "cred", type: "t", ttl: "2h" });
    graph.registerResource({ id: "r", type: "t", ttl: "2h", dependencies: ["cred"] });
    graph.registerResource({ id: "other", type: "t", ttl: "1m" });
    graph.validateOperation(op);
    graph.updateResource("other", { ttl: "2m" });
    expect(graph.validateOperation(op).cached).toBe(true);
    graph.updateResource("cred", { ttl: "5m" });
    const r = graph.validateOperation(op);
    expect(r.cached).toBe(false);
    expect(r.report.findings[0]?.ruleId).toBe("EG003");
  });

  it("invalidates when a missing resource gets registered or a resource is removed", () => {
    const clock = new ManualClock(T0);
    const graph = new ExpiryGraph({ clock });
    expect(graph.validateOperation(op).report.verdict).toBe("UNKNOWN");
    graph.registerResource({ id: "r", type: "t", ttl: "1h" });
    expect(graph.validateOperation(op)).toMatchObject({ cached: false });
    graph.removeResource("r");
    expect(graph.validateOperation(op).report.verdict).toBe("UNKNOWN");
  });

  it("with custom rules, results are reused only at the same instant", () => {
    const clock = new ManualClock(T0);
    const graph = new ExpiryGraph({ clock });
    graph.registerResource({ id: "r", type: "t", ttl: "1h" });
    graph.registerRule({
      id: "X1",
      code: "NOOP",
      title: "noop",
      description: "noop",
      priority: 500,
      evaluate: () => [],
    });
    graph.validateOperation(op);
    expect(graph.validateOperation(op).cached).toBe(true);
    clock.advance(1);
    expect(graph.validateOperation(op).cached).toBe(false);
  });

  it("can be disabled", () => {
    const graph = new ExpiryGraph({ clock: new ManualClock(T0), cacheSize: 0 });
    graph.registerResource({ id: "r", type: "t", ttl: "1h" });
    graph.validateOperation(op);
    expect(graph.validateOperation(op).cached).toBe(false);
  });

  it("property: a cached result always has the same verdict and findings as a fresh evaluation", () => {
    const wf = (
      ops: { q: number; d: number; sem: "START_ONLY" | "ENTIRE_EXECUTION" }[],
      startAt?: number,
    ): WorkflowSpec => ({
      id: "w",
      ...(startAt !== undefined ? { startAt } : {}),
      operations: ops.map((o, i) => ({
        id: `op${i}`,
        ...(i > 0 ? { dependsOn: [`op${i - 1}`] } : {}),
        queueDelay: o.q * M,
        maxDuration: o.d * M,
        retry: { maxAttempts: 2, backoff: "1m" },
        requiredResources: [{ id: i % 2 === 0 ? "url" : "cred", semantics: o.sem }],
      })),
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 120 }),
        fc.integer({ min: 1, max: 120 }),
        fc.array(
          fc.record({
            q: fc.integer({ min: 0, max: 20 }),
            d: fc.integer({ min: 1, max: 30 }),
            sem: fc.constantFrom("START_ONLY" as const, "ENTIRE_EXECUTION" as const),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        fc.boolean(),
        fc.array(fc.integer({ min: 0, max: 180 * M }), { minLength: 1, maxLength: 6 }),
        (credTtl, urlTtl, ops, absolute, steps) => {
          const clock = new ManualClock(T0);
          const cached = new ExpiryGraph({ clock });
          const fresh = new ExpiryGraph({ clock, cacheSize: 0 });
          for (const g of [cached, fresh]) {
            g.registerResource({ id: "cred", type: "aws-sts", ttl: credTtl * M });
            g.registerResource({ id: "url", type: "signed-url", ttl: urlTtl * M, dependencies: ["cred"] });
          }
          const spec = wf(ops, absolute ? T0 + 5 * M : undefined);
          cached.validateWorkflow(spec);
          for (const s of [...steps].sort((a, b) => a - b)) {
            clock.set(T0 + s);
            const a = cached.validateWorkflow(spec);
            const b = fresh.validateWorkflow(spec);
            expect(a.report.verdict).toBe(b.report.verdict);
            expect(a.report.findings.map((f) => `${f.ruleId}:${f.resourceId}:${f.operationId}`)).toEqual(
              b.report.findings.map((f) => `${f.ruleId}:${f.resourceId}:${f.operationId}`),
            );
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
