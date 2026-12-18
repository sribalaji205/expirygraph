// Runs the built CLI's analyze command with plain Node on the analyzer
// fixtures and checks the report: facts, UNKNOWN limitations, and resources
// that the core schema accepts.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = `${root}packages/cli/dist/bin.js`;
const { ResourceInputSchema } = await import(`${root}packages/core/dist/index.js`);
let failures = 0;
const check = (ok, label) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};

const run = spawnSync(process.execPath, [bin, "analyze", "packages/analyzer-typescript/fixtures", "--format", "json"], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, NO_COLOR: "1" },
});
check(run.status === 0, `analyze exits 0 (got ${run.status})`);
let report;
try {
  report = JSON.parse(run.stdout);
} catch {
  report = undefined;
}
check(report?.schemaVersion === 1, "JSON report with schemaVersion 1");
check(report?.filesScanned === 5, `scans the 5 fixtures (got ${report?.filesScanned})`);
const patterns = new Set((report?.facts ?? []).map((f) => f.pattern));
check(patterns.size === 8, `facts cover all 8 patterns (got ${patterns.size})`);
check(
  (report?.limitations ?? []).length > 0 && report.limitations.every((l) => l.verdict === "UNKNOWN"),
  "runtime values are reported as UNKNOWN limitations",
);
const bad = (report?.config?.resources ?? []).filter((r) => !ResourceInputSchema.safeParse(r).success);
check((report?.config?.resources ?? []).length > 0 && bad.length === 0, "generated resources pass the core schema");
check(run.stderr === "", "nothing on stderr");

const text = spawnSync(process.execPath, [bin, "analyze", "packages/analyzer-typescript/fixtures"], {
  cwd: root,
  encoding: "utf8",
  env: { ...process.env, NO_COLOR: "1" },
});
check(text.status === 0 && text.stdout.includes("only the listed call shapes"), "text output states the scope");
process.exit(failures === 0 ? 0 : 1);
