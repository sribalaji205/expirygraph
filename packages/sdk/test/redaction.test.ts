import { s3PresignedUrlAdapter } from "@expirygraph/adapter-aws";
import { jwtAdapter } from "@expirygraph/adapter-jwt";
import { describe, expect, it } from "vitest";
import { ExpiryGraph, type ExpiryGraphEvent, ManualClock } from "../src/index.js";

const T0 = Date.parse("2026-01-01T00:00:00Z");

// Synthetic values only: AWS's documented example key id and made-up signatures.
const SIGNATURE = "f".repeat(64);
const SESSION_TOKEN = "SyntheticSessionToken1234567890";
const URL_V4 = `https://bucket.s3.eu-west-1.amazonaws.com/a.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20260101%2Feu-west-1%2Fs3%2Faws4_request&X-Amz-Date=20260101T000000Z&X-Amz-Expires=3600&X-Amz-Security-Token=${SESSION_TOKEN}&X-Amz-SignedHeaders=host&X-Amz-Signature=${SIGNATURE}`;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const JWT = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "user-1", iat: T0 / 1000, exp: T0 / 1000 + 900 })}.c2lnbmF0dXJlLXN5bnRoZXRpYw`;

const FORBIDDEN = [
  SIGNATURE,
  SESSION_TOKEN,
  "AKIAIOSFODNN7EXAMPLE",
  JWT,
  "c2lnbmF0dXJlLXN5bnRoZXRpYw",
  "bucket.s3",
  "a.mp4",
  "user-1",
];

function expectClean(value: unknown) {
  const text = JSON.stringify(value);
  for (const secret of FORBIDDEN) expect(text).not.toContain(secret);
}

describe("secrets never reach results, events, errors or state", () => {
  it("adapter paths keep only derived metadata", async () => {
    const graph = new ExpiryGraph({ clock: new ManualClock(T0) });
    const events: ExpiryGraphEvent[] = [];
    graph.subscribe((e) => events.push(e));
    graph.registerAdapter(s3PresignedUrlAdapter);
    graph.registerAdapter(jwtAdapter);
    graph.registerResource({ id: "cred", type: "aws-sts", ttl: "30m" });
    const url = await graph.registerFromAdapter("aws-s3-presigned-url", "url", {
      url: URL_V4,
      options: { signingCredentialId: "cred" },
    });
    const token = await graph.registerFromAdapter("jwt", "token", { token: JWT });
    const report = graph.validateOperation({
      id: "op",
      maxDuration: "5m",
      requiredResources: [
        { id: "url", semantics: "START_ONLY" },
        { id: "token", semantics: "ENTIRE_EXECUTION" },
      ],
    });
    expectClean(url);
    expectClean(token);
    expectClean(report);
    expectClean(events);
    expectClean(graph.listResources());
    expectClean(graph);
    expect(graph.getResource("url")?.metadata).toEqual({
      signingVersion: "v4",
      sessionSigned: true,
      region: "eu-west-1",
      service: "s3",
    });
  });

  it("refuses secret-looking ids and types without echoing them", () => {
    const graph = new ExpiryGraph({ clock: new ManualClock(T0) });
    for (const bad of [
      () => graph.registerResource({ id: "AKIAIOSFODNN7EXAMPLE", type: "t", ttl: "1m" }),
      () => graph.registerResource({ id: "ok", type: URL_V4.slice(0, 64), ttl: "1m" }),
    ]) {
      try {
        bad();
        expect.unreachable("should throw");
      } catch (error) {
        expectClean(String(error));
      }
    }
  });

  it("drops secret metadata and redacts provenance details", () => {
    const graph = new ExpiryGraph({ clock: new ManualClock(T0) });
    const r = graph.registerResource({
      id: "r",
      type: "t",
      ttl: "1m",
      metadata: { apiKey: "x", note: URL_V4, region: "eu-west-1" },
      provenance: { source: "explicit", detail: `from ${URL_V4}`.slice(0, 256) },
    });
    expectClean(r);
    expect(r.metadata).toEqual({ note: "[REDACTED]", region: "eu-west-1" });
  });
});
