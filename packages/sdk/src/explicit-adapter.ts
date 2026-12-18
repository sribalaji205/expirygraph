import {
  type AdapterResult,
  adapterSuccess,
  adapterUnknown,
  type DurationInput,
  type ResourceAdapter,
  type TimeRefInput,
} from "@expirygraph/core";

/** Input for the generic adapter: an explicit expiry or TTL contract. */
export interface ExplicitExpiryInput {
  readonly type: string;
  readonly expiresAt?: TimeRefInput;
  readonly ttl?: DurationInput;
  /** Issue instant; with `ttl` only, defaults to the extraction instant. */
  readonly createdAt?: TimeRefInput;
  /** True when the resource is known never to expire. */
  readonly neverExpires?: boolean;
}

/**
 * Generic adapter for resources whose lifetime the application states
 * explicitly. Returns UNKNOWN when neither an expiry nor a TTL is given.
 */
export const explicitExpiryAdapter: ResourceAdapter<ExplicitExpiryInput> = {
  name: "explicit",
  resourceTypes: [],
  extract(input, context): AdapterResult {
    if (typeof input !== "object" || input === null || typeof input.type !== "string" || input.type.length === 0) {
      return adapterUnknown("explicit adapter needs an object with a type");
    }
    if (input.neverExpires === true) {
      if (input.expiresAt !== undefined || input.ttl !== undefined) {
        return adapterUnknown("neverExpires cannot be combined with expiresAt or ttl", input.type);
      }
      return adapterSuccess({ id: context.resourceId, type: input.type, expiration: "NEVER" });
    }
    if (input.expiresAt === undefined && input.ttl === undefined) {
      return adapterUnknown("no expiresAt or ttl was given, so the lifetime is unknown", input.type);
    }
    return adapterSuccess({
      id: context.resourceId,
      type: input.type,
      ...(input.createdAt !== undefined
        ? { createdAt: input.createdAt }
        : input.ttl !== undefined
          ? { createdAt: context.now }
          : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      ...(input.ttl !== undefined ? { ttl: input.ttl } : {}),
    });
  },
};
