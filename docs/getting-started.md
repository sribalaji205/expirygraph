# Getting started

This walkthrough takes about five minutes: build ExpiryGraph from source,
create an example configuration, run the check, read the first finding, fix
the configuration and run the check again. Every output below was captured
from a real run.

ExpiryGraph is not published to npm yet, so you build it from the repository.
You need [Bun](https://bun.sh) 1.4 or newer and Node.js 22.12 or newer.

## 1. Install from source

```sh
git clone https://github.com/sribalaji205/expirygraph.git
cd expirygraph
bun install
bun run build
```

The command-line tool is now at `packages/cli/dist/bin.js`. To call it as
`expirygraph`, add an alias for this shell:

```sh
alias expirygraph="node $PWD/packages/cli/dist/bin.js"
```

## 2. Create an example configuration

In an empty folder:

```sh
expirygraph init
```

```text
Created expirygraph.yaml. Next: expirygraph check expirygraph.yaml
```

The file describes a video job that is unsafe on purpose. An S3 presigned URL
is valid for 60 minutes, but it was signed with temporary credentials that
last only 30 minutes. The download starts after up to 25 minutes in a queue
and 15 minutes of preprocessing, at minute 40.

```yaml
resources:
  - id: signing-credential
    type: aws-sts
    ttl: 30m

  - id: input-video
    type: s3-presigned-url
    ttl: 60m
    dependencies:
      - id: signing-credential
        relation: BOUNDED_BY
```

## 3. Run the check

```sh
expirygraph check expirygraph.yaml
```

```text
VIOLATION Violations (1)
  EG003 DEPENDENCY_EXPIRES_EARLIER [error]
    resource input-video · operation download
    Operation "download" needs "input-video" at +40m (START_ONLY: when its latest attempt starts), but "input-video" is valid only until +30m, because it is bounded by "signing-credential" (path input-video → signing-credential); its own expiry at +1h would have been enough. Lifetime deficit: 10m.
    needed until +40m · expires +30m · bounded by signing-credential
    available 30m · required 40m · deficit 10m
    path: input-video -> signing-credential
    assumes: "input-video" has no createdAt; it is assumed to be issued at the workflow start.
    assumes: "signing-credential" has no createdAt; it is assumed to be issued at the workflow start.
    fix (EXTEND_DEPENDENCY_LIFETIME): Extend the lifetime of "signing-credential" (or sign "input-video" with longer-lived credentials), or refresh "signing-credential" and reissue "input-video" before "download".
    also matched: EG002, EG004

Result: VIOLATION · 1 violation(s), 0 unknown, 1 requirement(s) checked · exit 1
```

The command exits with code 1, so a CI job running it fails here.

## 4. Read the first finding

Each line answers one question:

| Line | What it tells you |
|---|---|
| `EG003 DEPENDENCY_EXPIRES_EARLIER` | The rule. The URL's own 60 minutes would be enough, but the credential that signed it ends it earlier. |
| `resource input-video · operation download` | Which resource fails, and for which step. |
| `needed until +40m · expires +30m` | When the step needs it, and when it actually stops working. |
| `available 30m · required 40m · deficit 10m` | The numbers: it is 10 minutes short. |
| `path: input-video -> signing-credential` | The dependency that causes the early expiry. |
| `assumes: …` | What the check assumed because the file did not say. |
| `fix (…)` | A suggested remediation. |
| `also matched: EG002, EG004` | Other rules that describe the same failure; only the most specific one is reported. |

For the rule itself:

```sh
expirygraph explain EG003
```

```text
EG003 DEPENDENCY_EXPIRES_EARLIER
Dependency expires earlier

The resource's own lifetime would be enough, but a BOUNDED_BY dependency (for example the credentials that signed a URL) ends it earlier; or a REQUIRED_AT_ISSUE dependency had already expired when the resource was issued.
```

All rules are listed in the [rule reference](rules.md).

## 5. Fix the configuration

Give the signing credential a lifetime longer than the 40 minutes the download
needs. In `expirygraph.yaml`, change the credential's `ttl`:

```yaml
  - id: signing-credential
    type: aws-sts
    ttl: 45m
```

In a real system this means requesting the temporary credentials with a longer
duration, or signing the URL just before the download.

## 6. Run the check again

```sh
expirygraph check expirygraph.yaml
```

```text
  No findings.

Result: VALID · 0 violation(s), 0 unknown, 1 requirement(s) checked · exit 0
  VALID means the declared lifetimes fit under the model's assumptions, not that access will succeed.
```

Exit code 0: the declared lifetimes fit.

## Next steps

- Add `expirygraph check` to CI. Exit codes: 0 passed, 1 violations, 2 invalid
  input, 3 unknown (use `--no-fail-on-unknown` to let unknowns pass). See the
  [CLI reference](cli.md).
- Check resources at run time with the [runtime SDK](sdk.md) and the
  [adapters](adapters.md) for presigned URLs, AWS credentials, JWTs and Redis.
- Let AI agents check resources before they act with the
  [MCP server](mcp.md).
- Find lifetimes in your TypeScript sources with the [analyzer](analyzer.md).
- If something does not work as expected, see [troubleshooting](troubleshooting.md).
