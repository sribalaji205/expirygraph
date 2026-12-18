# Resource adapters

Adapters turn something an application already has (a presigned URL, a JWT, a
cache key) into lifetime metadata. They only describe a resource; validation is
done by the engine. None of them makes network requests on its own, and none
keeps the raw input.

## The contract

The contract lives in `@expirygraph/core` (types and two helpers, no behaviour),
so adapter packages depend on core only, not on the SDK:

```ts
interface ResourceAdapter<Input> {
  readonly name: string;
  readonly resourceTypes: readonly string[];
  extract(input: Input, context: { resourceId: string; now: number }): AdapterResult | Promise<AdapterResult>;
}

type AdapterResult =
  | { status: "OK"; resource: ResourceInput; verified: boolean; notes: readonly string[] }
  | { status: "UNKNOWN"; reason: string; type?: string };
```

- `UNKNOWN` means the metadata could not be obtained or trusted. The SDK then
  registers the resource with an `UNKNOWN` expiry, so validation reports
  `UNKNOWN` instead of treating it as safe.
- `verified` is true only when authenticity was checked (for example a JWT
  signature checked by your verifier). Decoding is not verification.
- Adapters must not throw for bad input and must never put the input into the
  result. The SDK refuses (and does not store) a result that looks like it
  contains a token, key or signed URL.

Use with the SDK:

```ts
graph.registerAdapter(s3PresignedUrlAdapter);
const { resource, result } = await graph.registerFromAdapter("aws-s3-presigned-url", "input-video", {
  url: presignedUrl,
  options: { signingCredentialId: "signing-credential" },
});
```

Or call an adapter directly and pass `result.resource` to any registry.

## Generic: `explicitExpiryAdapter` (`@expirygraph/sdk`)

For lifetimes the application states itself: `{ type, expiresAt?, ttl?,
createdAt?, neverExpires? }`. Neither `expiresAt` nor `ttl` gives `UNKNOWN`.

## AWS (`@expirygraph/adapter-aws`)

No AWS SDK dependency, no network.

### `s3PresignedUrlAdapter` — input `{ url, options? }`

| URL | Read | Result |
|---|---|---|
| SigV4 (`X-Amz-Algorithm=AWS4-HMAC-SHA256`) | `X-Amz-Date`, `X-Amz-Expires` (1–604 800 s), region and service from `X-Amz-Credential` | `createdAt` + `ttl` |
| SigV2 (`AWSAccessKeyId` + `Expires`) | `Expires` (epoch seconds) | `expiresAt` |
| Anything else, malformed dates, out-of-range expiry | — | `UNKNOWN` |

Kept metadata: `signingVersion`, `sessionSigned`, `region`, `service`. Never
the URL, host, object key, signature, access key id or security token.

**Temporary credentials.** A URL with `X-Amz-Security-Token` was signed with
session credentials and stops working when they expire, even if its own
`X-Amz-Expires` is longer. Pass `options.signingCredentialId` (a registered
credential resource) to make the URL `BOUNDED_BY` it. Without it the result is
`UNKNOWN`, unless you set `options.assumeCredentialOutlivesUrl: true`, which is
recorded as an assumption.

### `awsTemporaryCredentialsAdapter` — input: STS `Credentials` or SDK v3 credentials

Reads `Expiration` (or `expiration`) only; access keys, secret keys and session
tokens in the object are ignored. No expiration (long-term keys, or a provider
that does not report it) gives `UNKNOWN`.

## JWT (`@expirygraph/adapter-jwt`)

`jwtAdapter` (or `createJwtAdapter({ verify?, type? })`) — input `{ token }`.

- Decodes `exp`, `iat` and `nbf` from a compact JWS. The token is decoded in
  memory and never stored or returned.
- **Decoding is not verification.** Results are `verified: false` unless you
  pass `verify`, a function that checks the signature with your keys and
  returns true. A rejecting or throwing verifier gives `UNKNOWN`.
- **An expiry check says nothing about authorization.** A token that is valid
  in time can still be revoked, have the wrong audience, or lack permissions.
- No `exp` gives `UNKNOWN`. Encrypted JWTs (JWE), malformed segments and
  invalid NumericDates give `UNKNOWN`. `nbf` is recorded as metadata
  (`notBefore`) and a note; not-before windows are not modelled by the engine.

## Redis (`@expirygraph/adapter-redis`)

`createRedisTtlAdapter(client)` — input `{ key }`. You supply the client; the
adapter needs only `pttl(key)` (wrap node-redis `pTTL` or ioredis `pttl` in
one line). ExpiryGraph never opens connections.

| PTTL | Result |
|---|---|
| `n ≥ 0` | `createdAt` = now, `ttl` = n ms |
| `-1` (no expiry) | `expiration: "NEVER"`, note "the key has no expiry" |
| `-2` (missing) | `UNKNOWN`: "the key does not exist" |
| client error, non-integer, other negatives | `UNKNOWN` (the error message is not kept; it may contain the key) |

The key is used only for the lookup; it is not stored.

## Writing an adapter

1. Read only what you need; never copy the input into `resource`, `notes` or
   `reason`.
2. Return `adapterUnknown(reason)` rather than throwing or guessing.
3. Mark `verified: true` only after a real authenticity check.
4. Avoid metadata keys containing words like `token`, `secret`, `signature` or
   `credential`: the core sanitizer drops them.
5. Test with synthetic fixtures and malformed input; assert the input never
   appears in `JSON.stringify(result)`.
