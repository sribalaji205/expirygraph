import { describe, expect, it } from "vitest";
import { validateWorkflow } from "../src/engine/validate.js";
import { InputValidationError, LimitExceededError } from "../src/errors.js";
import { normalizeModel } from "../src/model/schema.js";
import { looksSecret, redactText, sanitizeMetadata } from "../src/security/sanitize.js";
import { clock, T0 } from "./helpers.js";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const SIGNED = "https://bucket.s3.amazonaws.com/key.mp4?X-Amz-Algorithm=AWS4&X-Amz-Signature=abcdef123456";

describe("input validation", () => {
  it("rejects unknown fields (typos are not silently unbounded)", () => {
    expect(() =>
      validateWorkflow(
        { resources: [], workflow: { id: "w", operations: [{ id: "a", maxDuraton: "5m" }] } },
        { clock },
      ),
    ).toThrow(/maxDuraton|Unrecognized/i);
  });

  it.each(["__proto__", "constructor", "prototype", "../etc", "", "a b", "x".repeat(200)])("rejects id %j", (id) => {
    expect(() =>
      normalizeModel({ resources: [{ id, type: "x", ttl: "1m" }], workflow: { id: "w", operations: [] } }, { now: T0 }),
    ).toThrow(InputValidationError);
  });

  it("rejects duplicate ids", () => {
    expect(() =>
      normalizeModel(
        {
          resources: [
            { id: "a", type: "x" },
            { id: "a", type: "x" },
          ],
          workflow: { id: "w", operations: [] },
        },
        { now: T0 },
      ),
    ).toThrow(/Duplicate resource id/);
  });

  it("reports the path of an invalid duration or timestamp", () => {
    expect(() =>
      normalizeModel(
        { resources: [{ id: "a", type: "x", ttl: "5 minutes" }], workflow: { id: "w", operations: [] } },
        { now: T0 },
      ),
    ).toThrow(/resources\.a\.ttl/);
    expect(() =>
      normalizeModel(
        {
          resources: [{ id: "a", type: "x", expiresAt: "2026-02-30T00:00:00Z" }],
          workflow: { id: "w", operations: [] },
        },
        { now: T0 },
      ),
    ).toThrow(/resources\.a\.expiresAt/);
  });

  it("rejects non-object and malformed input", () => {
    for (const bad of [
      null,
      42,
      "x",
      [],
      { workflow: null },
      { resources: "x", workflow: { id: "w", operations: [] } },
    ]) {
      expect(() => validateWorkflow(bad, { clock })).toThrow(InputValidationError);
    }
  });

  it("does not pollute Object.prototype through crafted JSON", () => {
    const crafted = JSON.parse(
      `{"resources":[{"id":"a","type":"x","ttl":"1m","metadata":{"__proto__":{"polluted":true},"ok":"1"}}],"workflow":{"id":"w","operations":[],"__proto__":{"polluted":true}}}`,
    );
    try {
      validateWorkflow(crafted, { clock });
    } catch {
      // rejection is acceptable; pollution is not
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const model = normalizeModel(
      JSON.parse(
        `{"resources":[{"id":"a","type":"x","ttl":"1m","metadata":{"__proto__":{"polluted":true},"ok":"1"}}],"workflow":{"id":"w","operations":[]}}`,
      ),
      { now: T0 },
    );
    expect(model.resources[0]?.metadata).toEqual({ ok: "1" });
    expect(Object.getPrototypeOf(model.resources[0]?.metadata)).toBeNull();
  });
});

describe("limits", () => {
  it("rejects too many resources before parsing them", () => {
    const resources = Array.from({ length: 11 }, (_, i) => ({ id: `r${i}`, type: "x", ttl: "1m" }));
    expect(() =>
      normalizeModel({ resources, workflow: { id: "w", operations: [] } }, { now: T0, limits: { maxResources: 10 } }),
    ).toThrow(LimitExceededError);
  });

  it("rejects too many operations, dependencies, retries and excessive depth", () => {
    const ops = Array.from({ length: 6 }, (_, i) => ({
      id: `o${i}`,
      maxDuration: "1m",
      ...(i > 0 ? { dependsOn: [`o${i - 1}`] } : {}),
    }));
    expect(() =>
      validateWorkflow(
        { resources: [], workflow: { id: "w", operations: ops } },
        { clock, limits: { maxOperations: 5 } },
      ),
    ).toThrow(/maxOperations/);
    expect(() =>
      validateWorkflow(
        { resources: [], workflow: { id: "w", operations: ops } },
        { clock, limits: { maxGraphDepth: 3 } },
      ),
    ).toThrow(/maxGraphDepth/);
    expect(() =>
      validateWorkflow(
        { resources: [{ id: "a", type: "x", dependencies: ["b", "c", "d"] }], workflow: { id: "w", operations: [] } },
        { clock, limits: { maxDependenciesPerNode: 2 } },
      ),
    ).toThrow(/maxDependenciesPerNode/);
    expect(() =>
      validateWorkflow(
        {
          resources: [],
          workflow: { id: "w", operations: [{ id: "a", maxDuration: "1m", retry: { maxAttempts: 1000 } }] },
        },
        { clock },
      ),
    ).toThrow(/maxRetryAttempts/);
  });

  it("handles a 10 000-step chain within default limits", () => {
    const n = 10_000;
    const operations = Array.from({ length: n }, (_, i) => ({
      id: `o${i}`,
      maxDuration: "1s",
      ...(i > 0 ? { dependsOn: [`o${i - 1}`] } : {}),
    }));
    const report = validateWorkflow(
      {
        resources: [{ id: "t", type: "x", ttl: "3h" }],
        workflow: {
          id: "w",
          operations: [
            ...operations.slice(0, -1),
            {
              ...operations[n - 1],
              id: `o${n - 1}`,
              requiredResources: [{ id: "t", semantics: "START_ONLY" as const }],
            },
          ],
        },
      },
      { clock },
    );
    expect(report.verdict).toBe("VALID");
  });
});

describe("secret handling", () => {
  it("detects tokens, signed URLs and access keys", () => {
    expect(looksSecret(JWT)).toBe(true);
    expect(looksSecret(SIGNED)).toBe(true);
    expect(looksSecret("AKIAABCDEFGHIJKLMNOP")).toBe(true);
    expect(looksSecret("https://example.com/page?id=4")).toBe(false);
    expect(looksSecret("plain text")).toBe(false);
  });

  it("redacts secrets in free text but keeps the URL base", () => {
    const text = `see ${SIGNED} and ${JWT}`;
    const out = redactText(text);
    expect(out).not.toContain("abcdef123456");
    expect(out).not.toContain(JWT);
    expect(out).toContain("https://bucket.s3.amazonaws.com/key.mp4?[REDACTED]");
  });

  it("drops sensitive keys, non-scalars and secret-looking values", () => {
    const { metadata, removedKeys } = sanitizeMetadata({
      region: "us-east-1",
      sizeBytes: 10,
      public: false,
      password: "hunter2",
      apiKey: "x",
      SessionToken: "y",
      nested: { a: 1 },
      url: SIGNED,
      jwtCopy: JWT,
      "bad key": 1,
    });
    expect(metadata).toEqual({
      region: "us-east-1",
      sizeBytes: 10,
      public: false,
      url: "[REDACTED]",
      jwtCopy: "[REDACTED]",
    });
    expect(removedKeys).toEqual(
      expect.arrayContaining(["password", "apiKey", "SessionToken", "nested", "url", "jwtCopy", "(invalid key)"]),
    );
    expect(JSON.stringify(removedKeys)).not.toContain("hunter2");
  });

  it("never echoes secret values from metadata into reports", () => {
    const report = validateWorkflow(
      {
        resources: [{ id: "url", type: "s3-presigned-url", ttl: "1m", metadata: { link: SIGNED, token: JWT } }],
        workflow: {
          id: "w",
          operations: [
            { id: "get", maxDuration: "5m", requiredResources: [{ id: "url", semantics: "ENTIRE_EXECUTION" }] },
          ],
        },
      },
      { clock },
    );
    const json = JSON.stringify(report);
    expect(json).not.toContain("abcdef123456");
    expect(json).not.toContain(JWT);
  });
});
