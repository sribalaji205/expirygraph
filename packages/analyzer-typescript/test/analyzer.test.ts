import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ResourceInputSchema } from "@expirygraph/core";
import * as fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";
import {
  type AnalyzerFact,
  analyzePaths,
  analyzeSources,
  type CoverageLimitation,
  PATTERN_IDS,
  PATTERNS,
  parseJoseRelative,
  parseMsStyle,
  type ResourceFact,
} from "../src/index.js";

const PKG = fileURLToPath(new URL("..", import.meta.url));
const report = analyzePaths(["fixtures"], { root: PKG });

const factsIn = (file: string): AnalyzerFact[] => report.facts.filter((f) => f.file === `fixtures/${file}`);
const limitsIn = (file: string): CoverageLimitation[] =>
  report.limitations.filter((l) => l.file === `fixtures/${file}`);
const resource = (file: string, line: number): ResourceFact => {
  const f = factsIn(file).find((x) => x.line === line);
  if (f?.kind !== "resource") throw new Error(`no resource fact at ${file}:${line}`);
  return f;
};

describe("report shape", () => {
  it("scans the five fixtures and lists every pattern", () => {
    expect(report.schemaVersion).toBe(1);
    expect(report.filesScanned).toBe(5);
    expect(report.patterns.map((p) => p.id)).toEqual([...PATTERN_IDS]);
    expect(PATTERNS).toHaveLength(PATTERN_IDS.length);
    expect(report.scope).toMatch(/only the listed call shapes/);
  });

  it("generates resources that the core schema accepts", () => {
    expect(report.config.resources.length).toBeGreaterThan(0);
    for (const r of report.config.resources) expect(() => ResourceInputSchema.parse(r)).not.toThrow();
    for (const r of report.config.resources) expect(r.provenance?.source).toBe("inferred");
  });

  it("is deterministic", () => {
    expect(JSON.stringify(analyzePaths(["fixtures"], { root: PKG }))).toBe(JSON.stringify(report));
  });
});

describe("aws-s3-presign", () => {
  it("reads a literal expiresIn in seconds as explicit", () => {
    const f = resource("presign-worker.ts", 11);
    expect(f).toMatchObject({ pattern: "aws-s3-presign", ttlMs: 3_600_000, certainty: "explicit", source: "literal" });
    expect(f.resourceType).toBe("s3-presigned-url");
    expect(f.column).toBeGreaterThan(1);
  });

  it("resolves a same-file const as inferred", () => {
    expect(resource("presign-worker.ts", 12)).toMatchObject({ ttlMs: 600_000, certainty: "inferred", source: "const" });
  });

  it("applies the documented 900 s default when expiresIn is omitted", () => {
    const f = resource("presign-worker.ts", 13);
    expect(f).toMatchObject({ ttlMs: 900_000, certainty: "inferred", source: "library-default" });
    expect(f.notes.join(" ")).toMatch(/default of 900 s/);
  });

  it("flags expiresIn above the SigV4 maximum", () => {
    expect(resource("presign-worker.ts", 16).notes.join(" ")).toMatch(/exceeds the SigV4 maximum/);
  });

  it("reports runtime and spread values as UNKNOWN limitations, never a guess", () => {
    const lines = limitsIn("presign-worker.ts").map((l) => [l.line, l.verdict]);
    expect(lines).toEqual([
      [14, "UNKNOWN"],
      [15, "UNKNOWN"],
    ]);
    expect(factsIn("presign-worker.ts").some((f) => f.line === 14 || f.line === 15)).toBe(false);
  });
});

describe("queue-bullmq-delay", () => {
  it("records the delay and links the presigned URL passed in the job data", () => {
    const q = factsIn("presign-worker.ts").find((f) => f.kind === "queue-delay");
    expect(q).toMatchObject({ pattern: "queue-bullmq-delay", minDelayMs: 1_800_000, line: 17 });
    expect(q?.kind === "queue-delay" && q.carriesResources).toEqual([resource("presign-worker.ts", 12).resourceId]);
    const hint = report.operationHints.find((h) => h.from.line === 17);
    expect(hint).toMatchObject({ queueDelay: { min: "1800s" } });
    expect(hint?.requiredResources).toHaveLength(1);
  });
});

describe("jwt patterns", () => {
  it("jsonwebtoken: number is seconds, string uses ms units, numeric string is milliseconds", () => {
    expect(resource("tokens.ts", 8)).toMatchObject({
      pattern: "jwt-jsonwebtoken",
      ttlMs: 3_600_000,
      certainty: "explicit",
    });
    expect(resource("tokens.ts", 9)).toMatchObject({ ttlMs: 900_000, certainty: "inferred", source: "const" });
    const c = resource("tokens.ts", 10);
    expect(c.ttlMs).toBe(60_000);
    expect(c.notes.join(" ")).toMatch(/milliseconds in jsonwebtoken/);
  });

  it("jose: relative string is a lifetime, number is an absolute expiry", () => {
    expect(resource("tokens.ts", 13)).toMatchObject({ pattern: "jwt-jose", ttlMs: 7_200_000 });
    expect(resource("tokens.ts", 14)).toMatchObject({ expiresAtMs: 1_767_225_600_000 });
    const g = report.config.resources.find((r) => r.id === resource("tokens.ts", 14).resourceId);
    expect(g?.expiresAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("missing or runtime expiry becomes a limitation", () => {
    const l = limitsIn("tokens.ts");
    expect(l.map((x) => [x.line, x.pattern])).toEqual([
      [11, "jwt-jsonwebtoken"],
      [12, "jwt-jsonwebtoken"],
      [15, "jwt-jose"],
    ]);
    expect(l[0]?.reason).toMatch(/payload sets exp/);
  });

  it("every JWT fact says decoding is not authorization", () => {
    for (const f of factsIn("tokens.ts")) expect(f.notes.join(" ")).toMatch(/does not prove/);
  });
});

describe("redis-ttl", () => {
  it("covers the node-redis and ioredis TTL shapes", () => {
    const byId = Object.fromEntries(
      factsIn("cache.ts").flatMap((f) => (f.kind === "resource" ? [[`${f.resourceId}@${f.line}`, f.ttlMs]] : [])),
    );
    expect(byId).toMatchObject({
      "redis:report:latest@8": 120_000,
      "redis:report:preview@9": 1_500,
      "redis:legacy:key@10": 300_000,
      "redis:session:index@11": 3_600_000,
      "redis:report:latest@12": 60_000,
    });
  });

  it("uses the shortest lifetime when a key is written twice", () => {
    expect(report.config.resources.find((r) => r.id === "redis:report:latest")?.ttl).toBe("60s");
  });

  it("names dynamic keys by call site and ignores keys written without a TTL", () => {
    const dyn = resource("cache.ts", 13);
    expect(dyn.resourceId).toBe("redis-key:fixtures/cache.ts:13");
    expect(dyn.notes.join(" ")).toMatch(/computed at runtime/);
    expect(factsIn("cache.ts").some((f) => f.line === 14)).toBe(false);
    expect(limitsIn("cache.ts").map((l) => l.line)).toEqual([15]);
  });

  it("does not treat Map.set as Redis", () => {
    expect(factsIn("near-misses.ts")).toEqual([]);
    expect(limitsIn("near-misses.ts")).toEqual([]);
  });
});

describe("queues and timeouts", () => {
  it("SQS DelaySeconds, Temporal startToCloseTimeout, Step Functions TimeoutSeconds", () => {
    const facts = factsIn("workflows.ts");
    expect(facts.find((f) => f.pattern === "queue-sqs-delay")).toMatchObject({ minDelayMs: 120_000 });
    expect(facts.find((f) => f.pattern === "timeout-temporal-activity")).toMatchObject({ maxDurationMs: 300_000 });
    expect(facts.find((f) => f.pattern === "timeout-step-functions-task")).toMatchObject({
      maxDurationMs: 900_000,
      operationId: "state:Transcode",
    });
    expect(facts).toHaveLength(3);
    expect(limitsIn("workflows.ts").map((l) => [l.line, l.reason])).toEqual([[8, expect.stringMatching(/unbounded/)]]);
  });
});

describe("safety", () => {
  it("never copies argument text other than durations and safe Redis keys", () => {
    const json = JSON.stringify(report);
    expect(json).not.toContain("placeholder");
    expect(json).not.toContain("user-1");
    expect(json).not.toContain("arn:example");
  });

  it("does not put secret-looking Redis keys in ids", () => {
    const key = "AKIAIOSFODNN7EXAMPLE";
    const r = analyzeSources([
      { file: "a.ts", text: `import Redis from "ioredis";\nconst r = new Redis();\nr.set("${key}", "v", "EX", 10);\n` },
    ]);
    expect(JSON.stringify(r)).not.toContain(key);
    expect(r.facts[0]?.kind === "resource" && r.facts[0].resourceId).toBe("redis-key:a.ts:3");
  });

  it("supports require() bindings", () => {
    const r = analyzeSources([
      { file: "c.cjs", text: `const jwt = require("jsonwebtoken");\njwt.sign({}, k, { expiresIn: "1h" });\n` },
      { file: "d.cjs", text: `const { sign } = require("jsonwebtoken");\nsign({}, k, { expiresIn: 60 });\n` },
    ]);
    expect(r.facts.map((f) => (f.kind === "resource" ? f.ttlMs : 0))).toEqual([3_600_000, 60_000]);
  });
});

describe("file walking", () => {
  const dir = mkdtempSync(join(tmpdir(), "eg-analyzer-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "node_modules", "lib"), { recursive: true });
  const text =
    'import { getSignedUrl } from "@aws-sdk/s3-request-presigner";\ngetSignedUrl(c, cmd, { expiresIn: 60 });\n';
  writeFileSync(join(dir, "src", "a.ts"), text);
  writeFileSync(join(dir, "src", "b.ts"), text);
  writeFileSync(join(dir, "src", "types.d.ts"), text);
  writeFileSync(join(dir, "src", "notes.txt"), text);
  writeFileSync(join(dir, "node_modules", "lib", "index.js"), text);
  writeFileSync(join(dir, "big.ts"), `// ${"x".repeat(2048)}\n${text}`);
  symlinkSync(join(dir, "src"), join(dir, "linked"));

  it("skips node_modules, declaration files, non-sources and symbolic links", () => {
    const r = analyzePaths(["."], { root: dir, maxFileBytes: 1024 });
    expect(r.filesScanned).toBe(2);
    expect(r.facts.map((f) => f.file)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(r.filesSkipped).toEqual(
      expect.arrayContaining([
        { file: "linked", reason: "symbolic link (not followed)" },
        { file: "big.ts", reason: "larger than 1024 bytes" },
      ]),
    );
  });

  it("stops at maxFiles and says so", () => {
    const r = analyzePaths(["src"], { root: dir, maxFiles: 1 });
    expect(r.filesScanned).toBe(1);
    expect(r.filesSkipped).toContainEqual({ file: ".", reason: "stopped after 1 files (maxFiles)" });
  });

  it("reports a missing path instead of throwing", () => {
    expect(analyzePaths(["nope"], { root: dir }).filesSkipped).toEqual([
      { file: "nope", reason: "not found or not readable" },
    ]);
  });
});

describe("duration parsers", () => {
  it("ms-style strings", () => {
    expect(parseMsStyle("15m")).toBe(900_000);
    expect(parseMsStyle("2 days")).toBe(172_800_000);
    expect(parseMsStyle("1.5h")).toBe(5_400_000);
    expect(parseMsStyle("500")).toBe(500);
    expect(parseMsStyle("-1h")).toBeUndefined();
    expect(parseMsStyle("soon")).toBeUndefined();
  });

  it("jose relative strings, future only", () => {
    expect(parseJoseRelative("2h")).toBe(7_200_000);
    expect(parseJoseRelative("+30 minutes")).toBe(1_800_000);
    expect(parseJoseRelative("10 seconds from now")).toBe(10_000);
    expect(parseJoseRelative("-1h")).toBeUndefined();
    expect(parseJoseRelative("1h ago")).toBeUndefined();
  });

  it("whole numbers with a unit round-trip through parseMsStyle", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), fc.constantFrom("ms", "s", "m", "h", "d"), (n, unit) => {
        const factor = { ms: 1, s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 }[unit];
        expect(parseMsStyle(`${n}${unit}`)).toBe(n * factor);
      }),
    );
  });
});
