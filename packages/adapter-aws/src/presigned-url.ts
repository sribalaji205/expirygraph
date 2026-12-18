import { type AdapterResult, adapterSuccess, adapterUnknown, type ResourceAdapter } from "@expirygraph/core";

export const S3_PRESIGNED_URL_TYPE = "s3-presigned-url";

/** SigV4 allows presigned URLs to live at most 7 days. */
const MAX_SIGV4_EXPIRES_S = 604_800;

export interface PresignedUrlOptions {
  /**
   * Id of the registered credential resource that signed the URL. The URL is
   * then BOUNDED_BY that credential: it stops working when the credential
   * expires, even if `X-Amz-Expires` is longer.
   */
  readonly signingCredentialId?: string;
  /**
   * For URLs signed with temporary (session) credentials and no
   * `signingCredentialId`: set to true to accept the URL's own expiry anyway.
   * The assumption is recorded in the resource's provenance. Default false,
   * which returns UNKNOWN, because the real expiry may be earlier.
   */
  readonly assumeCredentialOutlivesUrl?: boolean;
}

/** Input: the presigned URL, used only to read its expiry parameters; it is never stored. */
export interface PresignedUrlInput {
  readonly url: string;
  readonly options?: PresignedUrlOptions;
}

/** Case-insensitive lookup of a query parameter. */
function param(params: URLSearchParams, name: string): string | null {
  const lower = name.toLowerCase();
  for (const [key, value] of params) if (key.toLowerCase() === lower) return value;
  return null;
}

/** Parses SigV4's basic ISO-8601 form, e.g. 20260101T000000Z. */
function parseAmzDate(value: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as [number, number, number, number, number, number, number];
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(ms);
  // Reject impossible dates such as month 13 that Date.UTC would roll over.
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h) return null;
  return ms;
}

function intParam(value: string | null): number | null {
  if (value === null || !/^\d{1,12}$/.test(value)) return null;
  return Number(value);
}

/**
 * Extracts expiry metadata from an S3 presigned URL (SigV4 or SigV2).
 * Keeps only: signature version, region and service (SigV4), whether session
 * credentials were used, and the timestamps. Never the URL, signature,
 * access key id or security token.
 */
export function extractPresignedUrl(input: PresignedUrlInput, resourceId: string): AdapterResult {
  if (typeof input !== "object" || input === null || typeof input.url !== "string") {
    return adapterUnknown("expected { url } with the presigned URL as a string", S3_PRESIGNED_URL_TYPE);
  }
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    return adapterUnknown("the value is not a valid URL", S3_PRESIGNED_URL_TYPE);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return adapterUnknown("the URL is not http(s)", S3_PRESIGNED_URL_TYPE);
  }
  const q = url.searchParams;
  const options = input.options ?? {};
  const sessionSigned = param(q, "X-Amz-Security-Token") !== null || param(q, "x-amz-security-token") !== null;
  const dependencies = options.signingCredentialId
    ? [{ id: options.signingCredentialId, relation: "BOUNDED_BY" as const }]
    : undefined;

  if (sessionSigned && !options.signingCredentialId && options.assumeCredentialOutlivesUrl !== true) {
    return adapterUnknown(
      "the URL was signed with temporary credentials, so it stops working when they expire, possibly before its own expiry; pass signingCredentialId (or assumeCredentialOutlivesUrl to accept the risk)",
      S3_PRESIGNED_URL_TYPE,
    );
  }
  const notes: string[] = [];
  if (sessionSigned) {
    notes.push(
      options.signingCredentialId
        ? `signed with temporary credentials; bounded by "${options.signingCredentialId}"`
        : "signed with temporary credentials; assumed (assumeCredentialOutlivesUrl) that they outlive the URL",
    );
  }

  const algorithm = param(q, "X-Amz-Algorithm");
  if (algorithm !== null) {
    if (algorithm !== "AWS4-HMAC-SHA256") {
      return adapterUnknown("unsupported X-Amz-Algorithm (expected AWS4-HMAC-SHA256)", S3_PRESIGNED_URL_TYPE);
    }
    const dateRaw = param(q, "X-Amz-Date");
    const issued = dateRaw === null ? null : parseAmzDate(dateRaw);
    if (issued === null) return adapterUnknown("missing or malformed X-Amz-Date", S3_PRESIGNED_URL_TYPE);
    const expiresS = intParam(param(q, "X-Amz-Expires"));
    if (expiresS === null || expiresS < 1 || expiresS > MAX_SIGV4_EXPIRES_S) {
      return adapterUnknown("missing or out-of-range X-Amz-Expires (1 to 604800 seconds)", S3_PRESIGNED_URL_TYPE);
    }
    // Scope: <access key id>/<date>/<region>/<service>/aws4_request. Only region and service are kept.
    const scope = (param(q, "X-Amz-Credential") ?? "").split("/");
    const region = scope.length === 5 && /^[a-z0-9-]{1,32}$/.test(scope[2] ?? "") ? (scope[2] as string) : undefined;
    const service = scope.length === 5 && /^[a-z0-9-]{1,32}$/.test(scope[3] ?? "") ? (scope[3] as string) : undefined;
    return adapterSuccess(
      {
        id: resourceId,
        type: S3_PRESIGNED_URL_TYPE,
        createdAt: issued,
        ttl: expiresS * 1000,
        ...(dependencies ? { dependencies } : {}),
        metadata: {
          signingVersion: "v4",
          sessionSigned,
          ...(region ? { region } : {}),
          ...(service ? { service } : {}),
        },
      },
      { notes },
    );
  }

  const expires = intParam(param(q, "Expires"));
  if (expires !== null && param(q, "AWSAccessKeyId") !== null) {
    return adapterSuccess(
      {
        id: resourceId,
        type: S3_PRESIGNED_URL_TYPE,
        expiresAt: expires * 1000,
        ...(dependencies ? { dependencies } : {}),
        metadata: { signingVersion: "v2", sessionSigned },
      },
      { notes },
    );
  }
  return adapterUnknown("no SigV4 or SigV2 presigning parameters found", S3_PRESIGNED_URL_TYPE);
}

/** Adapter for S3 presigned URLs. Input: `{ url, options? }`. */
export const s3PresignedUrlAdapter: ResourceAdapter<PresignedUrlInput> = {
  name: "aws-s3-presigned-url",
  resourceTypes: [S3_PRESIGNED_URL_TYPE],
  extract: (input, context) => extractPresignedUrl(input, context.resourceId),
};
