import { describe, expect, it } from "vitest";
import { validateCheckpoint } from "../src/engine/checkpoint.js";
import { validateOperation } from "../src/engine/validate.js";
import { InputValidationError } from "../src/errors.js";
import { ResourceRegistry } from "../src/registry.js";
import { ManualClock } from "../src/time/clock.js";
import { clock, min, T0 } from "./helpers.js";

describe("ResourceRegistry", () => {
  it("registers, lists, updates and removes resources", () => {
    const c = new ManualClock(T0);
    const reg = new ResourceRegistry({ clock: c });
    reg.register({ id: "creds", type: "aws-sts", ttl: "30m" });
    reg.register({ id: "url", type: "s3-presigned-url", ttl: "1h", dependencies: ["creds"] });
    expect(reg.size).toBe(2);
    expect(reg.list().map((r) => r.id)).toEqual(["creds", "url"]);
    expect(() => reg.register({ id: "url", type: "x", ttl: "1m" })).toThrow(/already registered/);

    const before = reg.remainingLifetime("url");
    expect(before.remainingMs).toBe(min(30));
    expect(before.boundBy).toEqual(["url", "creds"]);

    reg.update("creds", { ttl: "2h" });
    expect(reg.remainingLifetime("url").remainingMs).toBe(min(60));

    c.advance(min(61));
    const after = reg.remainingLifetime("url");
    expect(after.expired).toBe(true);
    expect(after.remainingMs).toBe(-min(1));

    expect(reg.remove("url")).toBe(true);
    expect(reg.remove("url")).toBe(false);
    expect(() => reg.remainingLifetime("url")).toThrow(InputValidationError);
    expect(() => reg.update("nope", { ttl: "1m" })).toThrow(/not registered/);
  });

  it("invalidates cached effective expiries when a dependency changes", () => {
    const reg = new ResourceRegistry({ clock });
    reg.register({ id: "a", type: "x", ttl: "10m" });
    reg.register({ id: "b", type: "x", ttl: "1h", dependencies: ["a"] });
    const first = reg.effectiveExpiries();
    expect(reg.effectiveExpiries()).toBe(first); // cached
    reg.update("a", { ttl: "20m" });
    expect(reg.effectiveExpiries()).not.toBe(first);
    expect(reg.effectiveExpiries().get("b")?.effectiveExpiresAt).toBe(T0 + min(20));
  });

  it("reports unknown and never-expiring resources honestly", () => {
    const reg = new ResourceRegistry({ clock });
    reg.register({ id: "doc", type: "document" });
    reg.register({ id: "pub", type: "url", expiration: "NEVER" });
    expect(reg.remainingLifetime("doc")).toMatchObject({ status: "unknown", remainingMs: null, expired: false });
    expect(reg.remainingLifetime("pub")).toMatchObject({ status: "never", remainingMs: Number.POSITIVE_INFINITY });
  });

  it("validates a workflow against registered resources", () => {
    const reg = new ResourceRegistry({ clock });
    reg.register({ id: "token", type: "jwt", ttl: "5m" });
    const report = reg.validateWorkflow({
      id: "w",
      operations: [
        { id: "call", maxDuration: "10m", requiredResources: [{ id: "token", semantics: "ENTIRE_EXECUTION" }] },
      ],
    });
    expect(report.verdict).toBe("VIOLATION");
  });

  it("keeps only sanitized metadata", () => {
    const reg = new ResourceRegistry({ clock });
    const r = reg.register({
      id: "url",
      type: "s3-presigned-url",
      ttl: "1h",
      metadata: { bucket: "media", accessToken: "abc", link: "https://b.s3.amazonaws.com/k?X-Amz-Signature=deadbeef" },
    });
    expect(r.metadata).toEqual({ bucket: "media", link: "[REDACTED]" });
    expect(JSON.stringify(reg.list())).not.toContain("deadbeef");
  });

  it("enforces the resource limit", () => {
    const reg = new ResourceRegistry({ clock, limits: { maxResources: 2 } });
    reg.register({ id: "a", type: "x", ttl: "1m" });
    reg.register({ id: "b", type: "x", ttl: "1m" });
    expect(() => reg.register({ id: "c", type: "x", ttl: "1m" })).toThrow(/maxResources/);
  });
});

describe("validateOperation", () => {
  it("validates one operation with explicit semantics", () => {
    const report = validateOperation(
      {
        id: "download-video",
        maxDuration: "2m",
        requiredResources: [{ id: "input-video", semantics: "ENTIRE_EXECUTION" }],
      },
      [{ id: "input-video", type: "signed-url", expiresAt: T0 + 60_000 }],
      { clock },
    );
    expect(report.verdict).toBe("VIOLATION");
    expect(report.findings[0]?.evidence.availableLifetimeMs).toBe(60_000);
    expect(report.findings[0]?.evidence.requiredLifetimeMs).toBe(120_000);
    expect(report.findings[0]?.evidence.deficitMs).toBe(60_000);
  });
});

describe("validateCheckpoint", () => {
  it("A17: an expired document reference at resume → EG009", () => {
    const report = validateCheckpoint(
      {
        id: "agent-checkpoint-7",
        capturedAt: T0 - min(180),
        resources: [
          { id: "doc-ref", type: "signed-url", createdAt: T0 - min(180), ttl: "1h" },
          { id: "session", type: "jwt", expiresAt: T0 + min(60) },
        ],
        remaining: {
          operations: [
            { id: "summarize", maxDuration: "5m", requiredResources: [{ id: "doc-ref", semantics: "START_ONLY" }] },
          ],
        },
      },
      { resumeAt: T0 },
    );
    expect(report.verdict).toBe("VIOLATION");
    expect(report.findings).toHaveLength(1);
    const f = report.findings[0];
    expect(f?.ruleId).toBe("EG009");
    expect(f?.resourceId).toBe("doc-ref");
    expect(f?.message).toMatch(/before resume/);
  });

  it("reports expired checkpoint resources even when no remaining step uses them", () => {
    const report = validateCheckpoint(
      { id: "cp", resources: [{ id: "old", type: "x", expiresAt: T0 - 1 }] },
      { clock },
    );
    expect(report.findings.map((f) => f.ruleId)).toEqual(["EG009"]);
    expect(report.findings[0]?.severity).toBe("warning");
  });

  it("treats a captured ttl without issue time as UNKNOWN, not fresh", () => {
    const report = validateCheckpoint(
      {
        id: "cp",
        resources: [{ id: "tok", type: "jwt", ttl: "1h" }],
        remaining: {
          operations: [{ id: "use", maxDuration: "1m", requiredResources: [{ id: "tok", semantics: "START_ONLY" }] }],
        },
      },
      { clock },
    );
    expect(report.verdict).toBe("UNKNOWN");
  });

  it("passes when resources outlive the remaining steps", () => {
    const report = validateCheckpoint(
      {
        id: "cp",
        resources: [{ id: "tok", type: "jwt", expiresAt: T0 + min(30) }],
        remaining: {
          operations: [
            { id: "use", maxDuration: "10m", requiredResources: [{ id: "tok", semantics: "ENTIRE_EXECUTION" }] },
          ],
        },
      },
      { clock },
    );
    expect(report.verdict).toBe("VALID");
  });
});
