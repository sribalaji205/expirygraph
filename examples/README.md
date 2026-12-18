# Examples

Each folder has an `unsafe.yaml` that ExpiryGraph rejects and a `safe.yaml`
with the fix. `node scripts/smoke-cli.mjs` runs all of them against the built
CLI and checks the exit codes (unsafe → 1, safe → 0).

| Folder | Scenario | Rule in `unsafe.yaml` |
|---|---|---|
| [signed-url-worker](signed-url-worker/) | Presigned URL bounded by shorter-lived signing credentials | EG003 `DEPENDENCY_EXPIRES_EARLIER` |
| [credential-expiration](credential-expiration/) | Retries run after the access token has expired | EG005 `RETRY_WINDOW_EXCEEDS_LIFETIME` |
| [human-approval](human-approval/) | Approval takes longer than the URL the next step needs | EG002 `INSUFFICIENT_LIFETIME` |
| [checkpoint-resume](checkpoint-resume/) | Agent resumes with a stale document link | EG009 `STALE_CHECKPOINT_RESOURCE` |

Code examples:

| Folder | Shows |
|---|---|
| [sdk-worker](sdk-worker/) | Runtime SDK with the AWS adapter: validate, violation, authorized refresh, revalidate |
| [agents](agents/) | Spec section 14 agent scenarios A–D; A drives the MCP server over stdio |
