import { type AdapterResult, adapterSuccess, adapterUnknown, type ResourceAdapter } from "@expirygraph/core";

export const JWT_TYPE = "jwt";

/** Longest token accepted (bytes of the compact form). */
const MAX_TOKEN_LENGTH = 16_384;

/**
 * Optional, caller-supplied signature check. Return true only when the token's
 * signature and issuer have been verified with your keys. ExpiryGraph never
 * verifies tokens itself.
 */
export type JwtVerifier = (token: string) => boolean | Promise<boolean>;

export interface JwtAdapterOptions {
  readonly verify?: JwtVerifier;
  /** Resource type to register; default "jwt". */
  readonly type?: string;
}

/** Input: the compact JWT. It is decoded in memory and never stored or returned. */
export interface JwtInput {
  readonly token: string;
}

function decodeSegment(segment: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error("not base64url");
  const json = Buffer.from(segment, "base64url").toString("utf8");
  return JSON.parse(json);
}

function numericDate(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1e11) return null;
  return Math.floor(value * 1000);
}

/**
 * Decodes `exp`, `iat` and `nbf`. Decoding is not verification: the result is
 * `verified: false` unless `options.verify` returns true. An expiry check says
 * nothing about whether the token authorizes anything.
 */
export async function extractJwt(
  input: JwtInput,
  resourceId: string,
  options: JwtAdapterOptions = {},
): Promise<AdapterResult> {
  const type = options.type ?? JWT_TYPE;
  if (typeof input !== "object" || input === null || typeof input.token !== "string") {
    return adapterUnknown("expected { token } with the JWT as a string", type);
  }
  const token = input.token;
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return adapterUnknown("token is empty or too long", type);
  const parts = token.split(".");
  if (parts.length !== 3) {
    return adapterUnknown(
      parts.length === 5 ? "encrypted JWTs (JWE) cannot be decoded without the key" : "not a compact JWS (3 parts)",
      type,
    );
  }
  let header: unknown;
  let payload: unknown;
  try {
    header = decodeSegment(parts[0] as string);
    payload = decodeSegment(parts[1] as string);
  } catch {
    return adapterUnknown("header or payload is not base64url-encoded JSON", type);
  }
  if (typeof header !== "object" || header === null || typeof payload !== "object" || payload === null) {
    return adapterUnknown("header or payload is not a JSON object", type);
  }
  const claims = payload as Record<string, unknown>;
  const exp = numericDate(claims.exp);
  const iat = numericDate(claims.iat);
  const nbf = numericDate(claims.nbf);
  if (exp === null || iat === null || nbf === null)
    return adapterUnknown("exp, iat or nbf is not a valid NumericDate", type);
  if (exp === undefined) {
    return adapterUnknown(
      "the token has no exp claim, so its lifetime is unknown (it may still be revoked or limited server-side)",
      type,
    );
  }

  let verified = false;
  if (options.verify) {
    try {
      verified = (await options.verify(token)) === true;
    } catch {
      verified = false;
    }
    if (!verified) return adapterUnknown("the supplied verifier rejected the token", type);
  }

  const alg = (header as Record<string, unknown>).alg;
  const notes = ["decoded, not verified by ExpiryGraph; expiry says nothing about authorization"];
  if (verified) notes[0] = "signature verified by the supplied verifier; expiry says nothing about authorization";
  if (nbf !== undefined) notes.push(`not valid before ${new Date(nbf).toISOString()}`);
  return adapterSuccess(
    {
      id: resourceId,
      type,
      ...(iat !== undefined ? { createdAt: iat } : {}),
      expiresAt: exp,
      metadata: {
        verified,
        ...(typeof alg === "string" && /^[A-Za-z0-9-]{1,16}$/.test(alg) ? { alg } : {}),
        ...(nbf !== undefined ? { notBefore: new Date(nbf).toISOString() } : {}),
      },
    },
    { verified, notes },
  );
}

/** Creates a JWT adapter, optionally with a verifier. */
export function createJwtAdapter(options: JwtAdapterOptions = {}): ResourceAdapter<JwtInput> {
  return {
    name: "jwt",
    resourceTypes: [options.type ?? JWT_TYPE],
    extract: (input, context) => extractJwt(input, context.resourceId, options),
  };
}

/** JWT adapter without verification. */
export const jwtAdapter: ResourceAdapter<JwtInput> = createJwtAdapter();
