# @expirygraph/adapter-aws

Lifetime metadata from S3 presigned URLs (SigV4 and SigV2) and temporary AWS
credentials, for ExpiryGraph. No AWS SDK dependency and no network requests.
The URL, host, object key, signature, access key id and session token are never
kept: only the timestamps, region, service and whether session credentials
signed the URL.

A URL signed with temporary credentials is `UNKNOWN` unless you link the
credential (`signingCredentialId`), because it stops working when they expire.

Details: [docs/adapters.md](../../docs/adapters.md). License: Apache-2.0.
