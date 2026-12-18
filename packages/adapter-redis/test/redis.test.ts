import { describe, expect, it } from "vitest";
import { createRedisTtlAdapter, extractRedisTtl, type RedisTtlClient } from "../src/index.js";

const NOW = Date.parse("2026-01-01T00:00:00Z");
const KEY = "session:user-42:secret-ish";

/** Mock client: no Redis, no network. */
function mock(values: Record<string, number | Error>): RedisTtlClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    pttl(key) {
      calls.push(key);
      const v = values[key];
      if (v instanceof Error) return Promise.reject(v);
      return Promise.resolve(v ?? -2);
    },
  };
}

describe("Redis TTL adapter", () => {
  it("turns PTTL into createdAt now + ttl", async () => {
    const client = mock({ [KEY]: 90_000 });
    const r = await extractRedisTtl(client, { key: KEY }, "cache", NOW);
    expect(r).toEqual({
      status: "OK",
      verified: false,
      notes: [],
      resource: { id: "cache", type: "redis-key", createdAt: NOW, ttl: 90_000, metadata: { ttlSource: "redis-pttl" } },
    });
    expect(client.calls).toEqual([KEY]);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("-1 (no expiry) is explicit NEVER; -2 (missing) is UNKNOWN", async () => {
    const client = mock({ forever: -1 });
    expect(await extractRedisTtl(client, { key: "forever" }, "k", NOW)).toMatchObject({
      status: "OK",
      resource: { expiration: "NEVER" },
      notes: ["the key has no expiry"],
    });
    expect(await extractRedisTtl(client, { key: "missing" }, "k", NOW)).toMatchObject({
      status: "UNKNOWN",
      reason: "the key does not exist",
    });
  });

  it("client errors give UNKNOWN without the error message (which may contain the key)", async () => {
    const client = mock({ [KEY]: new Error(`connection reset while reading ${KEY}`) });
    const r = await extractRedisTtl(client, { key: KEY }, "k", NOW);
    expect(r).toEqual({ status: "UNKNOWN", reason: "the Redis client failed (Error)", type: "redis-key" });
  });

  it("odd client results and bad input give UNKNOWN", async () => {
    expect((await extractRedisTtl(mock({ a: 1.5 }), { key: "a" }, "k", NOW)).status).toBe("UNKNOWN");
    expect((await extractRedisTtl(mock({ a: -3 }), { key: "a" }, "k", NOW)).status).toBe("UNKNOWN");
    expect((await extractRedisTtl(mock({}), { key: "" }, "k", NOW)).status).toBe("UNKNOWN");
    const synchronous: RedisTtlClient = { pttl: () => 5 };
    expect((await extractRedisTtl(synchronous, { key: "a" }, "k", NOW)).status).toBe("OK");
  });

  it("requires a client with pttl", async () => {
    expect(() => createRedisTtlAdapter({} as RedisTtlClient)).toThrow(TypeError);
    const adapter = createRedisTtlAdapter(mock({ a: 10 }));
    expect(adapter.name).toBe("redis-ttl");
    expect((await adapter.extract({ key: "a" }, { resourceId: "k", now: NOW })).status).toBe("OK");
  });
});
