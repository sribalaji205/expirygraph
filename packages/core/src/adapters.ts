import type { ResourceInput } from "./model/schema.js";
import { redactText } from "./security/sanitize.js";

/**
 * Resource adapters turn something an application already has (a signed URL,
 * a token, a cache key) into lifetime metadata. They are separate from
 * validation: an adapter only describes a resource; the engine decides.
 *
 * The contract lives in core (types and two helpers, no behaviour) so that
 * adapter packages depend only on core, not on the SDK.
 *
 * Adapters must never put the raw input (URL, token, signature, key) into the
 * result: not in `resource`, `notes` or `reason`.
 */

/** What every extraction receives besides its input. */
export interface AdapterContext {
  /** Id the resulting resource will be registered under. */
  readonly resourceId: string;
  /** Current instant (epoch ms) from the caller's clock. */
  readonly now: number;
}

/** Metadata was extracted. */
export interface AdapterSuccess {
  readonly status: "OK";
  /** Resource metadata, ready for `ResourceRegistry.register`. */
  readonly resource: ResourceInput;
  /**
   * True only when the adapter verified the metadata's authenticity (for
   * example a JWT signature checked by a caller-supplied verifier). Decoding a
   * value is not verification.
   */
  readonly verified: boolean;
  /** Human-readable notes, such as assumptions made. Never contain the input. */
  readonly notes: readonly string[];
}

/** Metadata could not be obtained or trusted; validation must treat it as UNKNOWN. */
export interface AdapterUnknown {
  readonly status: "UNKNOWN";
  /** Why, in words. Never contains the input. */
  readonly reason: string;
  /** Resource type the input would have had, when known. */
  readonly type?: string;
}

export type AdapterResult = AdapterSuccess | AdapterUnknown;

export interface ResourceAdapter<Input = unknown> {
  /** Unique adapter name, such as "aws-s3-presigned-url". */
  readonly name: string;
  /** Resource types the adapter produces. */
  readonly resourceTypes: readonly string[];
  /** Extracts metadata. May be async (for example a cache lookup). Must not throw for bad input. */
  extract(input: Input, context: AdapterContext): AdapterResult | Promise<AdapterResult>;
}

/** Builds an UNKNOWN result; the reason is passed through `redactText` as a safety net. */
export function adapterUnknown(reason: string, type?: string): AdapterUnknown {
  return { status: "UNKNOWN", reason: redactText(reason), ...(type !== undefined ? { type } : {}) };
}

/** Builds a successful result. */
export function adapterSuccess(
  resource: ResourceInput,
  options: { readonly verified?: boolean; readonly notes?: readonly string[] } = {},
): AdapterSuccess {
  return {
    status: "OK",
    resource,
    verified: options.verified ?? false,
    notes: (options.notes ?? []).map(redactText),
  };
}
