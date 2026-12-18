// Runs the built CLI (packages/cli/dist/bin.js) with plain Node on every
// example and checks the exit codes: unsafe.yaml -> 1, safe.yaml -> 0. Also
// checks that a reader closing the pipe early (`| head -1`) does not crash it.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = `${root}packages/cli/dist/bin.js`;
const expected = { "unsafe.yaml": 1, "safe.yaml": 0 };
let failures = 0;
// Config examples are the folders holding unsafe.yaml or safe.yaml (code
// examples such as sdk-worker have neither). A folder with only one of the
// two still fails below, because both are expected.
const dirs = readdirSync(`${root}examples`, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .filter((name) => Object.keys(expected).some((file) => existsSync(`${root}examples/${name}/${file}`)))
  .sort();
for (const dir of dirs) {
  for (const [file, code] of Object.entries(expected)) {
    const path = `examples/${dir}/${file}`;
    const run = spawnSync(process.execPath, [bin, "check", path, "--now", "2026-01-01T00:00:00Z", "--format", "json"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    });
    const verdict = run.status === 2 ? `error: ${run.stderr.trim()}` : JSON.parse(run.stdout).verdict;
    const ok = run.status === code;
    if (!ok) failures += 1;
    console.log(`${ok ? "ok  " : "FAIL"} ${path}: exit ${run.status} (${verdict}), expected ${code}`);
  }
}
// A reader that closes the pipe before the output arrives must not make the CLI
// crash with an EPIPE stack trace; it keeps its real exit code.
const early = await new Promise((resolve) => {
  const child = spawn(process.execPath, [bin, "check", "examples/signed-url-worker/unsafe.yaml"], {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  child.stdout.destroy();
  child.on("close", (code) => resolve({ code, stderr }));
});
const earlyOk = early.code === 1 && !early.stderr.includes("EPIPE");
if (!earlyOk) failures += 1;
console.log(
  `${earlyOk ? "ok  " : "FAIL"} reader closes pipe early: exit ${early.code}${early.stderr.includes("EPIPE") ? " (EPIPE crash)" : ""}, expected 1`,
);
process.exit(failures === 0 ? 0 : 1);
