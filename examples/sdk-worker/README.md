# SDK worker example

A video worker downloads an S3 object through a presigned URL after a 25-minute
queue wait and 15 minutes of preprocessing. The URL is valid for 60 minutes,
but it was signed with temporary credentials that last 30.

The example registers metadata through the AWS adapters (never the URL or
keys), validates the plan, gets a structured `EG003` violation, refreshes the
credentials and re-signs the URL through mock callbacks the application
registers, and validates again. Everything is local: a manual clock, synthetic
URLs and no network.

```sh
bun install && bun run build
node examples/sdk-worker/main.ts
```

Output from a real run:

```
1. Without lifetime validation
   download starts at +40m; the signing credentials expired at +30m -> HTTP 403 in production

2. Registered metadata for signing-credential and input-video
   input-video remaining: 30m (bounded by the credentials)

3. Validate the plan
   verdict VIOLATION
   EG003 DEPENDENCY_EXPIRES_EARLIER: deficit 10m
   recommendation EXTEND_DEPENDENCY_LIFETIME

4. Refresh through application callbacks, then revalidate
   signing-credential: refreshed
   input-video: refreshed
   verdict after revalidation VALID

Events: resource.registered, validation.completed, refresh.attempted, resource.updated, refresh.succeeded
SDK state: {"resources":2,"cachedResults":1,"rules":0,"adapters":["aws-temporary-credentials","aws-s3-presigned-url"],"refreshHandlers":["aws-sts","s3-presigned-url"]}
```

`node scripts/smoke-sdk.mjs` runs it and checks the verdicts and that no URL,
signature or token appears in the output.
