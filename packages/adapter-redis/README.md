# @expirygraph/adapter-redis

Reads key TTLs (`PTTL`) through a Redis client you supply and turns them into
lifetime metadata for ExpiryGraph. No Redis dependency; it never opens
connections. Missing keys and client errors are `UNKNOWN`; keys without expiry
are explicit `NEVER`. The key is not stored.

Details: [docs/adapters.md](../../docs/adapters.md). License: Apache-2.0.
