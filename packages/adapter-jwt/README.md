# @expirygraph/adapter-jwt

Decodes JWT `exp`, `iat` and `nbf` into lifetime metadata for ExpiryGraph.

- Decoding is not verification: results are `verified: false` unless you pass
  your own `verify` function.
- An expiry check says nothing about authorization.
- The token is never stored or returned. A token without `exp` is `UNKNOWN`.

Details: [docs/adapters.md](../../docs/adapters.md). License: Apache-2.0.
