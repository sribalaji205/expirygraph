import { type AdapterResult, adapterSuccess, adapterUnknown, type ResourceAdapter } from "@expirygraph/core";

export const REDIS_KEY_TYPE = "redis-key";

/**
 * The only client capability the adapter needs: Redis `PTTL`. Works with any
 * client you pass in (node-redis `client.pTTL`, ioredis `client.pttl`, …)
 * through a one-line wrapper. ExpiryGraph never opens connections itself.
 */
export interface RedisTtlClient {
  /** Milliseconds to live; -2 when the key does not exist, -1 when it has no expiry. */
  pttl(key: string): Promise<number> | number;
}

/** Input: the key to look up. The key is used only for the lookup and is not stored. */
export interface RedisKeyInput {
  readonly key: string;
}

/** Reads a key's TTL. Missing keys and client errors give UNKNOWN; keys without expiry give NEVER. */
export async function extractRedisTtl(
  client: RedisTtlClient,
  input: RedisKeyInput,
  resourceId: string,
  now: number,
): Promise<AdapterResult> {
  if (typeof input !== "object" || input === null || typeof input.key !== "string" || input.key.length === 0) {
    return adapterUnknown("expected { key } with a non-empty key", REDIS_KEY_TYPE);
  }
  let pttl: number;
  try {
    pttl = await client.pttl(input.key);
  } catch (error) {
    // The client's error message may contain the key or connection details; report only its kind.
    const name = error instanceof Error ? error.name : typeof error;
    return adapterUnknown(`the Redis client failed (${name})`, REDIS_KEY_TYPE);
  }
  if (typeof pttl !== "number" || !Number.isInteger(pttl)) {
    return adapterUnknown("the Redis client returned a non-integer PTTL", REDIS_KEY_TYPE);
  }
  if (pttl === -2) return adapterUnknown("the key does not exist", REDIS_KEY_TYPE);
  if (pttl === -1) {
    return adapterSuccess(
      { id: resourceId, type: REDIS_KEY_TYPE, expiration: "NEVER", metadata: { ttlSource: "redis-pttl" } },
      { notes: ["the key has no expiry"] },
    );
  }
  if (pttl < 0) return adapterUnknown(`unexpected PTTL value ${pttl}`, REDIS_KEY_TYPE);
  return adapterSuccess({
    id: resourceId,
    type: REDIS_KEY_TYPE,
    createdAt: now,
    ttl: pttl,
    metadata: { ttlSource: "redis-pttl" },
  });
}

/** Creates a Redis TTL adapter around a client you supply. */
export function createRedisTtlAdapter(client: RedisTtlClient): ResourceAdapter<RedisKeyInput> {
  if (typeof client !== "object" || client === null || typeof client.pttl !== "function") {
    throw new TypeError("createRedisTtlAdapter needs a client with a pttl(key) function.");
  }
  return {
    name: "redis-ttl",
    resourceTypes: [REDIS_KEY_TYPE],
    extract: (input, context) => extractRedisTtl(client, input, context.resourceId, context.now),
  };
}
