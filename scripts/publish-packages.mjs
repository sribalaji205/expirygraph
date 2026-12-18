// Packs and publishes every publishable package to npm, dependencies first.
// Used by .github/workflows/publish.yml; see docs/releasing.md.
//
//   node scripts/publish-packages.mjs            # dry run (default)
//   node scripts/publish-packages.mjs --publish  # really publish
//
// Run after `bun run build`. For each package it:
//   1. packs it with `bun pm pack`, which turns `workspace:*` into real versions;
//   2. checks the packed package.json (name, version, no `workspace:` left);
//   3. skips it when that exact version is already on npm, so a failed run can
//      be repeated safely;
//   4. runs `npm publish <tarball> --access public --provenance`, with
//      `--dry-run` unless --publish is given.
// The commands can be replaced with EXPIRYGRAPH_BUN and EXPIRYGRAPH_NPM (tests).

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packedManifestProblems, publishOrder, readPackages } from "./release-plan.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const publish = process.argv.includes("--publish");
const bun = process.env.EXPIRYGRAPH_BUN ?? "bun";
const npm = process.env.EXPIRYGRAPH_NPM ?? "npm";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error) throw new Error(`${command} could not be started: ${result.error.message}`);
  return result;
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}

const out = mkdtempSync(join(tmpdir(), "expirygraph-release-"));
const order = publishOrder(readPackages(root));
console.log(
  `${publish ? "Publishing" : "Dry run of"} ${order.length} packages: ${order.map((p) => p.name).join(", ")}`,
);

const summary = [];
for (const pkg of order) {
  const label = `${pkg.name}@${pkg.version}`;
  const before = new Set(readdirSync(out));
  const packed = run(bun, ["pm", "pack", "--destination", out], { cwd: pkg.dir });
  if (packed.status !== 0) fail(`packing ${label} failed:\n${packed.stderr || packed.stdout}`);
  const tarballs = readdirSync(out).filter((f) => f.endsWith(".tgz") && !before.has(f));
  if (tarballs.length !== 1) fail(`packing ${label} produced ${tarballs.length} tarballs`);
  const tarball = join(out, tarballs[0]);

  const manifest = run("tar", ["-xzOf", tarball, "package/package.json"]);
  if (manifest.status !== 0) fail(`cannot read package.json from ${tarballs[0]}`);
  const problems = packedManifestProblems(JSON.parse(manifest.stdout), pkg);
  if (problems.length > 0) fail(`${label} is not safe to publish:\n  ${problems.join("\n  ")}`);

  const existing = run(npm, ["view", label, "version"]);
  if (existing.status === 0 && existing.stdout.trim() === pkg.version) {
    console.log(`skip ${label}: already on npm`);
    summary.push(`${label}: already published`);
    continue;
  }

  const args = ["publish", tarball, "--access", "public", "--provenance"];
  if (!publish) args.push("--dry-run");
  const published = run(npm, args, { stdio: "inherit" });
  if (published.status !== 0) fail(`npm publish failed for ${label} (exit ${published.status})`);
  summary.push(`${label}: ${publish ? "published" : "dry run ok"}`);
}

console.log(`\nSummary\n  ${summary.join("\n  ")}`);
