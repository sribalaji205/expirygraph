// Synthetic fixture: Redis keys with TTLs (node-redis and ioredis call shapes).
import { createClient } from "redis";

const CACHE_SECONDS = 300;
const client = createClient();

export async function cache(userId: string, ttl: number) {
  await client.set("report:latest", "{}", { EX: 120 });
  await client.set("report:preview", "{}", { PX: 1500 });
  await client.set("legacy:key", "v", "EX", CACHE_SECONDS);
  await client.setEx("session:index", 3600, "v");
  await client.expire("report:latest", 60);
  await client.set(`user:${userId}`, "v", { EX: 900 });
  await client.set("forever", "v");
  await client.set("dynamic-ttl", "v", { EX: ttl });
}
