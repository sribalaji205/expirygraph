import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createJwtAdapter, extractJwt, jwtAdapter } from "../src/index.js";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const SIG = "c3ludGhldGljLXNpZ25hdHVyZQ";
const make = (payload: unknown, header: unknown = { alg: "RS256", typ: "JWT" }) =>
  `${b64(header)}.${b64(payload)}.${SIG}`;
const IAT = 1_767_225_600; // 2026-01-01T00:00:00Z

function clean(value: unknown, token: string) {
  const text = JSON.stringify(value);
  expect(text).not.toContain(token);
  expect(text).not.toContain(SIG);
  expect(text).not.toContain("alice");
}

describe("JWT adapter", () => {
  it("decodes exp and iat, marked verified: false", async () => {
    const token = make({ sub: "alice", iat: IAT, exp: IAT + 900 });
    const r = await extractJwt({ token }, "session");
    expect(r).toMatchObject({
      status: "OK",
      verified: false,
      resource: {
        id: "session",
        type: "jwt",
        createdAt: IAT * 1000,
        expiresAt: (IAT + 900) * 1000,
        metadata: { verified: false, alg: "RS256" },
      },
    });
    if (r.status === "OK") expect(r.notes[0]).toContain("not verified");
    clean(r, token);
  });

  it("records nbf as a note and metadata", async () => {
    const r = await extractJwt({ token: make({ exp: IAT + 60, nbf: IAT + 30 }) }, "t");
    expect(r).toMatchObject({ status: "OK", resource: { metadata: { notBefore: "2026-01-01T00:00:30.000Z" } } });
  });

  it("a token without exp is UNKNOWN, not 'never expires'", async () => {
    const r = await extractJwt({ token: make({ sub: "alice" }) }, "t");
    expect(r.status).toBe("UNKNOWN");
  });

  it.each([
    ["two parts", "a.b"],
    ["JWE (5 parts)", "a.b.c.d.e"],
    ["not base64url", "a$.b.c"],
    ["not JSON", `${Buffer.from("{").toString("base64url")}.${b64({ exp: 1 })}.x`],
    ["array payload", `${b64({ alg: "none" })}.${b64([1])}.x`],
    ["string exp", make({ exp: "tomorrow" })],
    ["negative exp", make({ exp: -1 })],
    ["empty", ""],
  ])("malformed (%s) gives UNKNOWN without echoing the token", async (_n, token) => {
    const r = await extractJwt({ token }, "t");
    expect(r.status).toBe("UNKNOWN");
    if (token.length > 3) expect(JSON.stringify(r)).not.toContain(token);
  });

  it("a supplied verifier sets verified: true; a rejecting or throwing verifier gives UNKNOWN", async () => {
    const token = make({ sub: "alice", exp: IAT + 60 });
    const ok = await createJwtAdapter({ verify: () => true }).extract({ token }, { resourceId: "t", now: 0 });
    expect(ok).toMatchObject({ status: "OK", verified: true, resource: { metadata: { verified: true } } });
    const no = await createJwtAdapter({ verify: async () => false }).extract({ token }, { resourceId: "t", now: 0 });
    expect(no.status).toBe("UNKNOWN");
    const boom = await createJwtAdapter({
      verify: () => {
        throw new Error(token);
      },
    }).extract({ token }, { resourceId: "t", now: 0 });
    expect(boom.status).toBe("UNKNOWN");
    clean(boom, token);
  });

  it("property: arbitrary input never throws", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 200 }), async (s) => {
        const r = await jwtAdapter.extract({ token: s }, { resourceId: "t", now: 0 });
        expect(["OK", "UNKNOWN"]).toContain(r.status);
      }),
    );
  });
});
