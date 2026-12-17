import type { SafeMetadata, SafeMetadataValue } from "../model/types.js";

/** Identifier pattern for resources, operations, workflows and checkpoints. */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * True for ids that match `ID_PATTERN` and are not reserved object keys.
 * Core stores ids only in `Map`s, but callers may key plain objects by id.
 */
export function isSafeId(id: string): boolean {
  return ID_PATTERN.test(id) && !FORBIDDEN_KEYS.has(id);
}
const METADATA_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|signature|credential|authorization|cookie|session[-_]?key|private[-_]?key|api[-_]?key|access[-_]?key)/i;

// Three base64url segments separated by dots (JWS compact serialization).
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/;
// Query parameters used by common URL signing schemes.
const SIGNED_URL_PATTERN =
  /[?&](x-amz-signature|x-amz-credential|x-amz-security-token|signature|sig|se|x-goog-signature|token|access_token)=/i;
const AWS_KEY_PATTERN = /\b(AKIA|ASIA)[A-Z0-9]{16}\b/;

export const REDACTED = "[REDACTED]";

export const MAX_METADATA_ENTRIES = 32;
export const MAX_METADATA_STRING = 256;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

/** True when a string looks like a credential, token or signed URL. */
export function looksSecret(value: string): boolean {
  return JWT_PATTERN.test(value) || SIGNED_URL_PATTERN.test(value) || AWS_KEY_PATTERN.test(value);
}

/** Replaces anything that looks like a secret inside free text. */
export function redactText(value: string): string {
  return value
    .replace(new RegExp(JWT_PATTERN.source, "g"), REDACTED)
    .replace(new RegExp(AWS_KEY_PATTERN.source, "g"), REDACTED)
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, (whole, base: string) =>
      SIGNED_URL_PATTERN.test(whole) ? `${base}?${REDACTED}` : whole,
    );
}

export interface SanitizeResult {
  readonly metadata: SafeMetadata | undefined;
  /** Keys dropped or values redacted, for reporting (never the values). */
  readonly removedKeys: readonly string[];
}

/**
 * Keeps only safe scalar metadata. Drops keys that are not plain identifiers
 * (including `__proto__`, `constructor`, `prototype`), keys whose names suggest
 * secrets, non-scalar values, and redacts string values that look like tokens
 * or signed URLs. The result has a null prototype and is frozen.
 */
export function sanitizeMetadata(input: unknown): SanitizeResult {
  if (input === undefined || input === null) return { metadata: undefined, removedKeys: [] };
  if (typeof input !== "object" || Array.isArray(input)) return { metadata: undefined, removedKeys: ["(metadata)"] };
  const out: Record<string, SafeMetadataValue> = Object.create(null);
  const removed: string[] = [];
  let count = 0;
  for (const key of Object.keys(input)) {
    const value = (input as Record<string, unknown>)[key];
    if (FORBIDDEN_KEYS.has(key) || !METADATA_KEY_PATTERN.test(key) || isSensitiveKey(key)) {
      removed.push(METADATA_KEY_PATTERN.test(key) ? key : "(invalid key)");
      continue;
    }
    if (count >= MAX_METADATA_ENTRIES) {
      removed.push(key);
      continue;
    }
    if (typeof value === "string") {
      if (looksSecret(value)) {
        out[key] = REDACTED;
        removed.push(key);
      } else {
        out[key] = value.length > MAX_METADATA_STRING ? `${value.slice(0, MAX_METADATA_STRING)}…` : value;
      }
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === "boolean") {
      out[key] = value;
    } else {
      removed.push(key);
      continue;
    }
    count++;
  }
  return { metadata: count > 0 ? Object.freeze(out) : undefined, removedKeys: removed };
}
