import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  awsTemporaryCredentialsAdapter,
  extractPresignedUrl,
  extractTemporaryCredentials,
  s3PresignedUrlAdapter,
} from "../src/index.js";

// Synthetic fixtures: AWS's documented example key id, fake signatures and tokens.
const SIG = "a".repeat(64);
const TOKEN = "FakeSessionToken0123456789";
const base = "https://bucket.s3.eu-west-1.amazonaws.com/path/to/object.mp4";
const v4 = (params: Record<string, string>) =>
  `${base}?${new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": "AKIAIOSFODNN7EXAMPLE/20260101/eu-west-1/s3/aws4_request",
    "X-Amz-Date": "20260101T090000Z",
    "X-Amz-Expires": "3600",
    "X-Amz-SignedHeaders": "host",
    "X-Amz-Signature": SIG,
    ...params,
  })}`;
const ISSUED = Date.parse("2026-01-01T09:00:00Z");

function clean(value: unknown) {
  const text = JSON.stringify(value);
  for (const s of [SIG, TOKEN, "AKIAIOSFODNN7EXAMPLE", "object.mp4", "bucket"]) expect(text).not.toContain(s);
}

describe("S3 presigned URL (SigV4)", () => {
  it("reads X-Amz-Date and X-Amz-Expires and keeps only safe metadata", () => {
    const r = extractPresignedUrl({ url: v4({}) }, "video");
    expect(r).toEqual({
      status: "OK",
      verified: false,
      notes: [],
      resource: {
        id: "video",
        type: "s3-presigned-url",
        createdAt: ISSUED,
        ttl: 3_600_000,
        metadata: { signingVersion: "v4", sessionSigned: false, region: "eu-west-1", service: "s3" },
      },
    });
    clean(r);
  });

  it("session-signed URLs are UNKNOWN unless the signing credential is linked", () => {
    const url = v4({ "X-Amz-Security-Token": TOKEN });
    const unknown = extractPresignedUrl({ url }, "video");
    expect(unknown.status).toBe("UNKNOWN");
    clean(unknown);

    const linked = extractPresignedUrl({ url, options: { signingCredentialId: "cred" } }, "video");
    expect(linked.status).toBe("OK");
    if (linked.status === "OK") {
      expect(linked.resource.dependencies).toEqual([{ id: "cred", relation: "BOUNDED_BY" }]);
      expect(linked.notes[0]).toContain('bounded by "cred"');
    }
    clean(linked);

    const assumed = extractPresignedUrl({ url, options: { assumeCredentialOutlivesUrl: true } }, "video");
    expect(assumed.status).toBe("OK");
    if (assumed.status === "OK") expect(assumed.notes[0]).toContain("assumed");
  });

  it("parameter names are case-insensitive", () => {
    const url = `${base}?x-amz-algorithm=AWS4-HMAC-SHA256&x-amz-date=20260101T090000Z&x-amz-expires=60&x-amz-signature=${SIG}`;
    const r = extractPresignedUrl({ url }, "v");
    expect(r.status).toBe("OK");
    if (r.status === "OK") expect(r.resource.ttl).toBe(60_000);
  });

  it.each([
    ["bad date", { "X-Amz-Date": "2026-01-01T09:00:00Z" }],
    ["impossible date", { "X-Amz-Date": "20261301T090000Z" }],
    ["expires too long", { "X-Amz-Expires": "604801" }],
    ["expires zero", { "X-Amz-Expires": "0" }],
    ["expires not a number", { "X-Amz-Expires": "1h" }],
    ["unsupported algorithm", { "X-Amz-Algorithm": "AWS4-ECDSA-P256-SHA256" }],
  ])("malformed (%s) gives UNKNOWN without echoing the URL", (_name, params) => {
    const r = extractPresignedUrl({ url: v4(params) }, "v");
    expect(r.status).toBe("UNKNOWN");
    clean(r);
  });

  it("non-URLs, other schemes and unsigned URLs give UNKNOWN", () => {
    expect(extractPresignedUrl({ url: "not a url" }, "v").status).toBe("UNKNOWN");
    expect(extractPresignedUrl({ url: "ftp://x/y?X-Amz-Expires=1" }, "v").status).toBe("UNKNOWN");
    expect(extractPresignedUrl({ url: base }, "v").status).toBe("UNKNOWN");
    expect(extractPresignedUrl(null as unknown as { url: string }, "v").status).toBe("UNKNOWN");
  });

  it("property: arbitrary strings never throw and never leak into the result", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (s) => {
        const r = extractPresignedUrl({ url: `${base}?${s}&X-Amz-Signature=${SIG}` }, "v");
        expect(JSON.stringify(r)).not.toContain(SIG);
      }),
    );
  });
});

describe("S3 presigned URL (SigV2)", () => {
  it("reads Expires as an absolute instant", () => {
    const url = `${base}?AWSAccessKeyId=AKIAIOSFODNN7EXAMPLE&Expires=1767258000&Signature=abc%2Bdef`;
    const r = extractPresignedUrl({ url }, "v");
    expect(r).toMatchObject({
      status: "OK",
      resource: { expiresAt: 1_767_258_000_000, metadata: { signingVersion: "v2" } },
    });
    clean(r);
  });
});

describe("temporary credentials", () => {
  it("reads STS Expiration and SDK v3 expiration, never keys", () => {
    const sts = extractTemporaryCredentials(
      {
        AccessKeyId: "AKIAIOSFODNN7EXAMPLE",
        SecretAccessKey: "secret",
        SessionToken: TOKEN,
        Expiration: "2026-01-01T09:30:00Z",
      },
      "cred",
    );
    expect(sts).toMatchObject({
      status: "OK",
      resource: { id: "cred", type: "aws-sts", expiresAt: ISSUED + 30 * 60_000 },
    });
    clean(sts);
    expect(JSON.stringify(sts)).not.toContain('secret"');
    const v3 = extractTemporaryCredentials({ expiration: new Date(ISSUED) }, "cred");
    expect(v3).toMatchObject({ status: "OK", resource: { expiresAt: ISSUED } });
  });

  it("missing or invalid expiration gives UNKNOWN", () => {
    expect(extractTemporaryCredentials({ AccessKeyId: "x" }, "c").status).toBe("UNKNOWN");
    expect(extractTemporaryCredentials({ Expiration: "tomorrow-ish" }, "c").status).toBe("UNKNOWN");
    expect(extractTemporaryCredentials({ Expiration: new Date(Number.NaN) }, "c").status).toBe("UNKNOWN");
  });

  it("adapters expose names and types", async () => {
    expect(s3PresignedUrlAdapter.resourceTypes).toEqual(["s3-presigned-url"]);
    const r = await awsTemporaryCredentialsAdapter.extract({ Expiration: ISSUED }, { resourceId: "c", now: 0 });
    expect(r.status).toBe("OK");
  });
});
