import { readFileSync } from "node:fs";
import { fixedClock, ManualClock } from "@expirygraph/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExpiryGraphServer, type ExpiryGraphServerOptions, TOOL_ERROR_CODES, VERSION } from "../src/index.js";

const START = Date.parse("2026-01-01T09:00:00Z");
const MIN = 60_000;

interface Result {
  readonly isError?: boolean;
  readonly content: readonly { type: string; text?: string }[];
  readonly structuredContent?: Record<string, unknown>;
}

const open: Client[] = [];
afterEach(async () => {
  for (const c of open.splice(0)) await c.close();
});

async function connect(options: ExpiryGraphServerOptions = {}) {
  const { server, graph } = createExpiryGraphServer({ clock: fixedClock(START), ...options });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientSide);
  open.push(client);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Result> =>
    (await client.callTool({ name, arguments: args })) as Result;
  return { client, graph, call };
}

const text = (r: Result) => r.content.map((c) => c.text ?? "").join("\n");
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary structured tool output by path.
const sc = (r: Result) => r.structuredContent as Record<string, any>;
const errorCode = (r: Result) => (sc(r)?.error as { code?: string } | undefined)?.code;

/** Spec §10: the URL is valid 60m but bounded by a 30m credential; download starts at 40m. */
async function registerSignedUrl(call: (n: string, a: Record<string, unknown>) => Promise<Result>) {
  expect(
    (await call("register_resource", { id: "signing-credential", type: "aws-sts", ttl: "30m" })).isError,
  ).toBeFalsy();
  const r = await call("register_resource", {
    id: "input-video",
    type: "s3-presigned-url",
    ttl: "60m",
    dependencies: [{ id: "signing-credential", relation: "BOUNDED_BY" }],
  });
  expect(r.isError).toBeFalsy();
}

const videoWorkflow = {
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

describe("tool list", () => {
  it("exposes exactly the nine documented tools", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "check_resource",
        "explain_violation",
        "list_resources",
        "recommend_refresh",
        "register_resource",
        "update_resource",
        "validate_checkpoint",
        "validate_operation",
        "validate_workflow",
      ].sort(),
    );
    // No tool performs refreshes or other privileged actions.
    expect(tools.some((t) => /rotate|refresh_resource|exec|shell/.test(t.name))).toBe(false);
  });

  it("reports the package version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe("validation tools", () => {
  it("validate_workflow returns the spec §10 violation with top-level numbers", async () => {
    const { call } = await connect();
    await registerSignedUrl(call);
    const r = await call("validate_workflow", { workflow: videoWorkflow });
    expect(r.isError).toBeFalsy();
    const s = sc(r);
    expect(s.verdict).toBe("VIOLATION");
    expect(s.resourceId).toBe("input-video");
    expect(s.operationId).toBe("download");
    expect(s.availableLifetimeMs).toBe(30 * MIN);
    expect(s.requiredLifetimeMs).toBe(40 * MIN);
    expect(s.deficitMs).toBe(10 * MIN);
    expect(s.recommendation).toBe("EXTEND_DEPENDENCY_LIFETIME");
    expect(s.findings[0].ruleId).toBe("EG003");
    expect(s.findings[0].dependencyPath).toEqual(["input-video", "signing-credential"]);
    expect(text(r)).toContain("VIOLATION");
  });

  it("validate_operation: VALID when the lifetime fits, VIOLATION when it does not", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "token", type: "jwt", ttl: "10m" });
    const fits = await call("validate_operation", {
      operation: {
        id: "call-api",
        maxDuration: "5m",
        requiredResources: [{ id: "token", semantics: "ENTIRE_EXECUTION" }],
      },
    });
    expect(sc(fits).verdict).toBe("VALID");
    expect(sc(fits).recommendation).toBe("NONE");
    const late = await call("validate_operation", {
      operation: {
        id: "call-api",
        maxDuration: "5m",
        requiredResources: [{ id: "token", semantics: "ENTIRE_EXECUTION" }],
      },
      startAt: "2026-01-01T09:08:00Z",
    });
    expect(sc(late).verdict).toBe("VIOLATION");
    expect(sc(late).deficitMs).toBe(3 * MIN);
  });

  it("START_ONLY vs ENTIRE_EXECUTION change the verdict for the same plan", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "url", type: "signed-url", ttl: "10m" });
    const op = (semantics: string) => ({
      operation: { id: "download", maxDuration: "20m", requiredResources: [{ id: "url", semantics }] },
    });
    expect(sc(await call("validate_operation", op("START_ONLY"))).verdict).toBe("VALID");
    expect(sc(await call("validate_operation", op("ENTIRE_EXECUTION"))).verdict).toBe("VIOLATION");
  });

  it("an unbounded duration gives UNKNOWN, never VALID", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "token", type: "jwt", ttl: "10m" });
    const r = await call("validate_operation", {
      operation: {
        id: "agent-task",
        maxDuration: "unbounded",
        requiredResources: [{ id: "token", semantics: "ENTIRE_EXECUTION" }],
      },
    });
    expect(sc(r).verdict).toBe("UNKNOWN");
  });

  it("validate_checkpoint flags an expired document reference", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "doc-link", type: "signed-url", expiresAt: "2026-01-01T08:00:00Z" });
    const r = await call("validate_checkpoint", {
      checkpoint: {
        id: "cp-1",
        resources: ["doc-link"],
        remaining: [
          { id: "summarize", maxDuration: "2m", requiredResources: [{ id: "doc-link", semantics: "START_ONLY" }] },
        ],
      },
    });
    expect(sc(r).verdict).toBe("VIOLATION");
    expect(sc(r).resourceId).toBe("doc-link");
  });

  it("validate_checkpoint refuses unregistered resources with NOT_FOUND", async () => {
    const { call } = await connect();
    const r = await call("validate_checkpoint", { checkpoint: { id: "cp", resources: ["missing"] } });
    expect(r.isError).toBe(true);
    expect(errorCode(r)).toBe("NOT_FOUND");
  });

  it("requirements without semantics are rejected (no silent default)", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "token", type: "jwt", ttl: "10m" });
    const r = await call("validate_operation", {
      operation: { id: "op", maxDuration: "1m", requiredResources: [{ id: "token" }] },
    });
    expect(r.isError).toBe(true);
  });
});

describe("resource tools", () => {
  it("check_resource reproduces the spec §13 example numbers", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "input-video", type: "s3-presigned-url", ttl: "2m" });
    const r = await call("check_resource", { id: "input-video", requiredFor: "5m" });
    expect(sc(r)).toMatchObject({
      verdict: "VIOLATION",
      resourceId: "input-video",
      availableLifetimeMs: 120_000,
      requiredLifetimeMs: 300_000,
      deficitMs: 180_000,
      recommendation: "REFRESH_RESOURCE",
    });
  });

  it("check_resource: needing it exactly at expiry is a violation; one ms less is valid", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "t", type: "jwt", ttl: "5m" });
    const atExpiry = await call("check_resource", { id: "t", requiredFor: 5 * MIN });
    expect(sc(atExpiry).verdict).toBe("VIOLATION");
    expect(sc(atExpiry).deficitMs).toBe(0);
    expect(sc(await call("check_resource", { id: "t", requiredFor: 5 * MIN - 1 })).verdict).toBe("VALID");
  });

  it("check_resource: unknown expiry is UNKNOWN; NEVER is VALID; expired is VIOLATION", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "u", type: "cache", expiration: "UNKNOWN" });
    await call("register_resource", { id: "n", type: "cache", expiration: "NEVER" });
    await call("register_resource", { id: "e", type: "jwt", expiresAt: "2026-01-01T08:59:00Z" });
    expect(sc(await call("check_resource", { id: "u" })).verdict).toBe("UNKNOWN");
    expect(sc(await call("check_resource", { id: "n", requiredFor: "1d" })).verdict).toBe("VALID");
    const e = sc(await call("check_resource", { id: "e" }));
    expect(e.verdict).toBe("VIOLATION");
    expect(e.code).toBe("RESOURCE_EXPIRED");
  });

  it("check_resource accepts requiredUntil and refuses both forms at once", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "t", type: "jwt", ttl: "5m" });
    expect(sc(await call("check_resource", { id: "t", requiredUntil: { offset: "10m" } })).deficitMs).toBe(5 * MIN);
    const both = await call("check_resource", { id: "t", requiredFor: "1m", requiredUntil: { offset: "1m" } });
    expect(errorCode(both)).toBe("INVALID_INPUT");
  });

  it("update_resource changes the verdict; list_resources shows remaining lifetime", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "t", type: "jwt", ttl: "2m" });
    expect(sc(await call("check_resource", { id: "t", requiredFor: "5m" })).verdict).toBe("VIOLATION");
    const u = await call("update_resource", { id: "t", patch: { ttl: "1h" } });
    expect(u.isError).toBeFalsy();
    expect(sc(await call("check_resource", { id: "t", requiredFor: "5m" })).verdict).toBe("VALID");
    const list = sc(await call("list_resources"));
    expect(list.count).toBe(1);
    expect(list.resources[0]).toMatchObject({ id: "t", type: "jwt", status: "known", remainingMs: 60 * MIN });
  });

  it("list_resources shows a URL bounded by its credential", async () => {
    const { call } = await connect();
    await registerSignedUrl(call);
    const list = sc(await call("list_resources"));
    const url = list.resources.find((r: { id: string }) => r.id === "input-video");
    expect(url.remainingMs).toBe(30 * MIN);
    expect(url.boundBy).toContain("signing-credential");
  });

  it("returns stable error codes for duplicate, unknown and missing resources", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "t", type: "jwt", ttl: "1m" });
    expect(errorCode(await call("register_resource", { id: "t", type: "jwt", ttl: "1m" }))).toBe("INVALID_INPUT");
    expect(errorCode(await call("update_resource", { id: "nope", patch: { ttl: "1m" } }))).toBe("NOT_FOUND");
    expect(errorCode(await call("check_resource", { id: "nope" }))).toBe("NOT_FOUND");
    expect(errorCode(await call("register_resource", { id: "bad", type: "jwt", ttl: "soon" }))).toBe("INVALID_INPUT");
  });
});

describe("recommend_refresh and explain_violation", () => {
  it("recommends refreshing the credential and the URL, and performs nothing", async () => {
    const { call, graph } = await connect();
    await registerSignedUrl(call);
    const before = JSON.stringify(graph.listResources());
    const r = sc(await call("recommend_refresh", { workflow: videoWorkflow }));
    expect(r.performed).toBe(false);
    expect(r.verdict).toBe("VIOLATION");
    const ids = r.recommendations.map((x: { resourceId: string }) => x.resourceId).sort();
    expect(ids).toEqual(["input-video", "signing-credential"]);
    expect(JSON.stringify(graph.listResources())).toBe(before);
  });

  it("recommends nothing when the plan fits", async () => {
    const { call } = await connect();
    await call("register_resource", { id: "t", type: "jwt", ttl: "1h" });
    const r = sc(
      await call("recommend_refresh", {
        operation: { id: "op", maxDuration: "5m", requiredResources: [{ id: "t", semantics: "START_ONLY" }] },
      }),
    );
    expect(r.recommendations).toEqual([]);
  });

  it("needs exactly one of operation or workflow", async () => {
    const { call } = await connect();
    expect(errorCode(await call("recommend_refresh", {}))).toBe("INVALID_INPUT");
  });

  it("explains rules by id or code, and refuses unknown rules", async () => {
    const { call } = await connect();
    expect(sc(await call("explain_violation", { rule: "EG003" })).code).toBe("DEPENDENCY_EXPIRES_EARLIER");
    expect(sc(await call("explain_violation", { rule: "insufficient_lifetime" })).ruleId).toBe("EG002");
    expect(errorCode(await call("explain_violation", { rule: "EG999" }))).toBe("NOT_FOUND");
  });
});

describe("secret refusal", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTVUJKRUNUTUFSSyJ9.c2lnbmF0dXJlbWFyaw";
  const signedUrl =
    "https://leakbucket.s3.amazonaws.com/secret-object.mp4?X-Amz-Signature=c0ffee1234c0ffee&X-Amz-Expires=3600";
  const cases: [string, Record<string, unknown>][] = [
    ["JWT in metadata", { id: "a", type: "jwt", ttl: "1m", metadata: { note: jwt } }],
    ["signed URL in metadata", { id: "b", type: "url", ttl: "1m", metadata: { source: signedUrl } }],
    ["AWS key id as type", { id: "c", type: "AKIAIOSFODNN7EXAMPLE", ttl: "1m" }],
    ["URL with a query string", { id: "d", type: "url", ttl: "1m", metadata: { link: "https://x.example/a?b=c" } }],
    ["secret-named metadata key", { id: "e", type: "aws-sts", ttl: "1m", metadata: { sessionToken: "abc" } }],
    ["JWT as id", { id: jwt, type: "jwt", ttl: "1m" }],
  ];

  for (const [name, args] of cases) {
    it(`refuses ${name} without storing or echoing it`, async () => {
      const { call } = await connect();
      const r = await call("register_resource", args);
      expect(r.isError).toBe(true);
      if (name !== "JWT as id" || errorCode(r)) expect(errorCode(r)).toBe("SECRET_REFUSED");
      const out = JSON.stringify(r);
      for (const marker of ["SUBJECTMARK", "c0ffee1234", "leakbucket", "secret-object", "AKIAIOSFODNN7EXAMPLE", jwt]) {
        expect(out).not.toContain(marker);
      }
      expect(sc(await call("list_resources")).count).toBe(0);
    });
  }

  it("refuses secrets inside workflow descriptions too", async () => {
    const { call } = await connect();
    const r = await call("validate_workflow", {
      workflow: { id: "w", operations: [{ id: "op", description: `fetch ${signedUrl}` }] },
    });
    expect(errorCode(r)).toBe("SECRET_REFUSED");
    expect(JSON.stringify(r)).not.toContain("c0ffee1234");
  });

  it("writes nothing to stderr or stdout while serving tool calls", async () => {
    const err = vi.spyOn(process.stderr, "write");
    const out = vi.spyOn(process.stdout, "write");
    const { call } = await connect();
    await registerSignedUrl(call);
    await call("validate_workflow", { workflow: videoWorkflow });
    await call("register_resource", { id: "x", type: "jwt", ttl: "1m", metadata: { note: jwt } });
    await call("check_resource", { id: "missing" });
    expect(err).not.toHaveBeenCalled();
    expect(out).not.toHaveBeenCalled();
  });
});

describe("limits", () => {
  it("caps the number of resources per session", async () => {
    const { call } = await connect({ limits: { maxResources: 2 } });
    await call("register_resource", { id: "a", type: "t", ttl: "1m" });
    await call("register_resource", { id: "b", type: "t", ttl: "1m" });
    expect(errorCode(await call("register_resource", { id: "c", type: "t", ttl: "1m" }))).toBe("LIMIT_EXCEEDED");
  });

  it("caps the request size", async () => {
    const { call } = await connect({ maxRequestBytes: 200 });
    const r = await call("register_resource", { id: "a", type: "t", ttl: "1m", metadata: { note: "x".repeat(250) } });
    expect(errorCode(r)).toBe("LIMIT_EXCEEDED");
  });

  it("caps workflow size", async () => {
    const { call } = await connect({ limits: { maxOperations: 3 } });
    const operations = Array.from({ length: 4 }, (_, i) => ({ id: `op${i}`, maxDuration: "1m" }));
    expect(errorCode(await call("validate_workflow", { workflow: { id: "w", operations } }))).toBe("LIMIT_EXCEEDED");
  });

  it("documents every error code it can return", () => {
    expect(TOOL_ERROR_CODES).toEqual([
      "INVALID_INPUT",
      "SECRET_REFUSED",
      "LIMIT_EXCEEDED",
      "NOT_FOUND",
      "INTERNAL_ERROR",
    ]);
  });
});

describe("session isolation", () => {
  it("two server instances never share resources", async () => {
    const a = await connect();
    const b = await connect();
    await a.call("register_resource", { id: "only-in-a", type: "jwt", ttl: "1m" });
    expect(sc(await a.call("list_resources")).count).toBe(1);
    expect(sc(await b.call("list_resources")).count).toBe(0);
    expect(errorCode(await b.call("check_resource", { id: "only-in-a" }))).toBe("NOT_FOUND");
  });

  it("follows the injected clock", async () => {
    const clock = new ManualClock(START);
    const { call } = await connect({ clock });
    await call("register_resource", { id: "t", type: "jwt", ttl: "10m" });
    clock.advance(4 * MIN);
    expect(sc(await call("check_resource", { id: "t" })).availableLifetimeMs).toBe(6 * MIN);
  });
});
