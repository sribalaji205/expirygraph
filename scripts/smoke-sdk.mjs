// Runs the SDK example (examples/sdk-worker/main.ts) with plain Node against
// the built packages and checks the flow: VIOLATION (EG003) -> refresh ->
// VALID, with no URL, signature or token in the output.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = spawnSync(process.execPath, ["examples/sdk-worker/main.ts"], { cwd: root, encoding: "utf8" });
const out = `${run.stdout}\n${run.stderr}`;
const checks = [
  ["exit code 0", run.status === 0],
  [
    "initial EG003 violation",
    /verdict VIOLATION/.test(out) && /EG003 DEPENDENCY_EXPIRES_EARLIER: deficit 10m/.test(out),
  ],
  ["both resources refreshed", /signing-credential: refreshed/.test(out) && /input-video: refreshed/.test(out)],
  ["VALID after revalidation", /verdict after revalidation VALID/.test(out)],
  ["no secrets in output", !/X-Amz-Signature|example-session-token|AKIAIOSFODNN7EXAMPLE|https:\/\//.test(out)],
];
let failures = 0;
for (const [name, ok] of checks) {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} sdk-worker: ${name}`);
}
if (failures > 0) console.log(out);
process.exit(failures === 0 ? 0 : 1);
