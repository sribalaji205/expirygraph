import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ExpiryGraph,
  type ExpiryGraphEvent,
  ManualClock,
  type RefreshRequest,
  type WorkflowSpec,
} from "../src/index.js";

const M = 60_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");

const workflow: WorkflowSpec = {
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

function setup() {
  const clock = new ManualClock(T0);
  const graph = new ExpiryGraph({ clock });
  graph.registerResource({ id: "cred", type: "aws-sts", ttl: "30m" });
  graph.registerResource({ id: "url", type: "signed-url", ttl: "60m", dependencies: ["cred"] });
  const events: ExpiryGraphEvent[] = [];
  graph.subscribe((e) => events.push(e));
  return { clock, graph, events };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("refresh callbacks", () => {
  it("nothing is refreshed without a registered handler", async () => {
    const { graph } = setup();
    const r = await graph.refreshAndRevalidate({ workflow });
    expect(r.verdict).toBe("VIOLATION");
    expect(r.after).toBeUndefined();
    expect(r.refreshed).toEqual([
      {
        resourceId: "cred",
        outcome: "skipped",
        attempts: 0,
        reason: 'no refresh handler registered for type "aws-sts"',
      },
      {
        resourceId: "url",
        outcome: "skipped",
        attempts: 0,
        reason: 'no refresh handler registered for type "signed-url"',
      },
    ]);
  });

  it("refreshes dependency then dependent, and always revalidates after success", async () => {
    const { clock, graph, events } = setup();
    const calls: RefreshRequest[] = [];
    graph.registerRefreshHandler("aws-sts", (req) => {
      calls.push(req);
      return { expiresAt: clock.now() + 2 * 60 * M };
    });
    graph.registerRefreshHandler("signed-url", (req) => {
      calls.push(req);
      return { ttl: "1h" };
    });
    const r = await graph.refreshAndRevalidate({ workflow });
    expect(calls.map((c) => c.resourceId)).toEqual(["cred", "url"]);
    expect(calls[0]?.trigger).toEqual({ ruleId: "EG003", code: "DEPENDENCY_EXPIRES_EARLIER", deficitMs: 10 * M });
    expect(r.before.report.verdict).toBe("VIOLATION");
    expect(r.after?.cached).toBe(false);
    expect(r.verdict).toBe("VALID");
    expect(events.filter((e) => e.type === "refresh.succeeded").map((e) => e.resourceId)).toEqual(["cred", "url"]);
  });

  it("a refreshed credential does not rescue a URL signed with the old one", async () => {
    const { clock, graph } = setup();
    graph.registerRefreshHandler("aws-sts", () => ({ expiresAt: clock.now() + 2 * 60 * M }));
    const r = await graph.refreshAndRevalidate({ workflow });
    expect(r.refreshed.map((x) => `${x.resourceId}:${x.outcome}`)).toEqual(["cred:refreshed", "url:skipped"]);
    expect(r.verdict).toBe("VIOLATION");
    expect(graph.remainingLifetime("url").remainingMs).toBe(30 * M);
    expect(graph.remainingLifetime("url").boundBy).toEqual(["url", "cred (previous issue)"]);
    // Re-issuing the URL (an explicit update of its lifetime) clears the pin.
    graph.updateResource("url", { createdAt: clock.now(), ttl: "60m" });
    expect(graph.remainingLifetime("url").remainingMs).toBe(60 * M);
  });

  it("bounded attempts: failing handlers stop after maxAttempts and report the reason", async () => {
    const { graph, events } = setup();
    let n = 0;
    graph.registerRefreshHandler(
      "aws-sts",
      () => {
        n++;
        throw new Error("network down https://sts.example/?X-Amz-Signature=abc");
      },
      { maxAttempts: 3 },
    );
    const r = await graph.refreshAndRevalidate({ workflow }, { onlyResources: ["cred"] });
    expect(n).toBe(3);
    const cred = r.refreshed.find((x) => x.resourceId === "cred");
    expect(cred).toMatchObject({ outcome: "failed", attempts: 3 });
    expect(cred?.reason).toBe("Error: network down [URL]");
    expect(cred?.reason).not.toContain("X-Amz-Signature=abc");
    expect(r.after).toBeUndefined();
    expect(events.filter((e) => e.type === "refresh.attempted")).toHaveLength(3);
  });

  it("null results and results without a lifetime count as failed attempts", async () => {
    const { graph } = setup();
    graph.registerRefreshHandler("aws-sts", () => null, { maxAttempts: 1 });
    graph.registerRefreshHandler("signed-url", () => ({ metadata: { a: 1 } }), { maxAttempts: 1 });
    const r = await graph.refreshAndRevalidate({ workflow });
    expect(r.refreshed.map((x) => x.reason)).toEqual([
      "handler returned no new lifetime",
      "handler returned no new lifetime",
    ]);
  });

  it("an invalid lifetime from the handler is refused and the old resource stays", async () => {
    const { graph } = setup();
    graph.registerRefreshHandler("aws-sts", () => ({ ttl: "not-a-duration" }), { maxAttempts: 1 });
    const r = await graph.refreshAndRevalidate({ workflow }, { onlyResources: ["cred"] });
    expect(r.refreshed[0]?.reason).toMatch(/invalid lifetime/);
    expect(graph.remainingLifetime("cred").remainingMs).toBe(30 * M);
  });

  it("times out a hanging handler and aborts its signal", async () => {
    vi.useFakeTimers();
    const { graph } = setup();
    let aborted = false;
    graph.registerRefreshHandler(
      "aws-sts",
      ({ signal }) =>
        new Promise(() => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
      { maxAttempts: 1, timeoutMs: 50 },
    );
    const pending = graph.refreshAndRevalidate({ workflow }, { onlyResources: ["cred"] });
    await vi.advanceTimersByTimeAsync(60);
    const r = await pending;
    expect(aborted).toBe(true);
    expect(r.refreshed[0]).toMatchObject({ outcome: "failed", reason: "attempt 1 timed out after 50 ms" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("respects onlyResources, refreshable: false and maxRefreshes", async () => {
    const clock = new ManualClock(T0);
    const graph = new ExpiryGraph({ clock });
    graph.registerResource({
      id: "cred",
      type: "aws-sts",
      ttl: "30m",
      refresh: { refreshable: true, maxRefreshes: 1 },
    });
    graph.registerResource({
      id: "url",
      type: "signed-url",
      ttl: "60m",
      dependencies: ["cred"],
      refresh: { refreshable: false },
    });
    graph.registerRefreshHandler("aws-sts", () => ({ ttl: "35m" }));
    graph.registerRefreshHandler("signed-url", () => ({ ttl: "1h" }));

    const first = await graph.refreshAndRevalidate({ workflow }, { onlyResources: ["url"] });
    expect(first.refreshed.map((x) => x.reason)).toEqual([
      "not in onlyResources",
      "resource is declared not refreshable",
    ]);

    const second = await graph.refreshAndRevalidate({ workflow });
    expect(second.refreshed[0]).toMatchObject({ resourceId: "cred", outcome: "refreshed" });

    graph.updateResource("cred", { createdAt: clock.now(), ttl: "1m" });
    const third = await graph.refreshAndRevalidate({ workflow });
    expect(third.refreshed[0]).toMatchObject({
      resourceId: "cred",
      outcome: "skipped",
      reason: "refresh limit reached (1)",
    });
  });

  it("validates handler options and refuses a second handler for the same type", () => {
    const { graph } = setup();
    expect(() => graph.registerRefreshHandler("t", () => null, { maxAttempts: 0 })).toThrow(/1 to 5/);
    expect(() => graph.registerRefreshHandler("t", () => null, { maxAttempts: 6 })).toThrow(/1 to 5/);
    expect(() => graph.registerRefreshHandler("t", () => null, { timeoutMs: 0 })).toThrow(/timeoutMs/);
    graph.registerRefreshHandler("t", () => null);
    expect(() => graph.registerRefreshHandler("t", () => null)).toThrow(/already registered/);
    expect(graph.unregisterRefreshHandler("t")).toBe(true);
  });

  it("does not refresh when the plan is already valid", async () => {
    const clock = new ManualClock(T0);
    const graph = new ExpiryGraph({ clock });
    graph.registerResource({ id: "url", type: "signed-url", ttl: "2h" });
    let called = false;
    graph.registerRefreshHandler("signed-url", () => {
      called = true;
      return { ttl: "1h" };
    });
    const r = await graph.refreshAndRevalidate({ workflow });
    expect(r).toMatchObject({ verdict: "VALID", refreshed: [] });
    expect(called).toBe(false);
  });
});
