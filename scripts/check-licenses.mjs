#!/usr/bin/env node
// Fails when any installed package (direct or transitive) has a license
// outside the allow-list. Reads node_modules/**/package.json only; no network.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ALLOWED = new Set(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"]);

// Named exceptions for build/test tooling that is never bundled into or
// shipped with a published package. Each entry needs a reason; anything not
// listed here must use an ALLOWED license.
const DEV_TOOL_EXCEPTIONS = new Map([
  ["lightningcss", "MPL-2.0; required by Vite, which Vitest runs on. Test-time only, used unmodified, never shipped."],
  [
    "@iconify-json/simple-icons",
    "CC0-1.0 public-domain dedication; icon data VitePress requires at docs build time; never shipped.",
  ],
]);

/** Exception entry for a package name, including its platform binaries (lightningcss-linux-x64-gnu, …). */
function exceptionFor(name) {
  for (const [base, reason] of DEV_TOOL_EXCEPTIONS) {
    if (name === base || name.startsWith(`${base}-`)) return reason;
  }
  return undefined;
}
const root = process.argv[2] ?? "node_modules";

/** True when an SPDX expression is satisfiable with allowed licenses. */
function allowed(expr) {
  if (typeof expr !== "string" || expr.length === 0) return false;
  const e = expr.replace(/[()]/g, " ").trim();
  if (/ OR /i.test(e)) return e.split(/ OR /i).some((p) => allowed(p.trim()));
  if (/ AND /i.test(e)) return e.split(/ AND /i).every((p) => allowed(p.trim()));
  return ALLOWED.has(e);
}

function licenseOf(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(" OR ");
  return "";
}

const seen = new Map();
const depsOf = new Map();
const bad = [];
const excepted = [];
function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    // Bun's isolated installs keep every package (incl. transitive ones) in
    // node_modules/.bun/<name@version>/node_modules/<name>; walk it too.
    if (name.startsWith(".") && name !== ".bun") continue;
    const full = join(dir, name);
    // Scope folders and Bun's store hold packages one level down. The store
    // (.bun/<name>@<version>/node_modules/<name>) has every installed version;
    // .bun/node_modules is a hoisted view (one version per name, plus the
    // workspace links), so both are walked.
    if (name.startsWith("@") || name === ".bun" || name === "node_modules") {
      walk(full);
      continue;
    }
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    try {
      const pkg = JSON.parse(readFileSync(join(full, "package.json"), "utf8"));
      if (pkg.name && pkg.version) {
        const key = `${pkg.name}@${pkg.version}`;
        if (!seen.has(key)) {
          const lic = licenseOf(pkg);
          seen.set(key, lic);
          if (!depsOf.has(pkg.name)) depsOf.set(pkg.name, Object.keys(pkg.dependencies ?? {}));
          if (!pkg.private && !allowed(lic)) {
            const reason = exceptionFor(pkg.name);
            if (reason) excepted.push(`${key}: ${reason}`);
            else bad.push(`${key}: ${lic || "(none)"}`);
          }
        }
      }
    } catch {
      // not a package directory
    }
    walk(join(full, "node_modules"));
  }
}
walk(root);

// An exception is only valid for tooling: it must not be reachable from the
// runtime dependencies of any workspace package that gets published.
const shipped = new Set();
const queue = [];
for (const dir of readdirSync("packages")) {
  try {
    const pkg = JSON.parse(readFileSync(join("packages", dir, "package.json"), "utf8"));
    if (!pkg.private) {
      queue.push(...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {}));
    }
  } catch {
    // not a package directory
  }
}
while (queue.length > 0) {
  const name = queue.pop();
  if (shipped.has(name)) continue;
  shipped.add(name);
  queue.push(...(depsOf.get(name) ?? []));
}
for (const name of shipped) {
  if (exceptionFor(name) !== undefined) {
    bad.push(
      `${name}: license exception is for dev tooling only, but it is a runtime dependency of a published package`,
    );
  }
}

const counts = {};
for (const lic of seen.values()) counts[lic || "(none)"] = (counts[lic || "(none)"] ?? 0) + 1;
console.log(
  `Checked ${seen.size} packages. Licenses: ${Object.entries(counts)
    .sort()
    .map(([k, v]) => `${k}=${v}`)
    .join(", ")}`,
);
if (bad.length > 0) {
  console.error(`Disallowed or missing licenses (${bad.length}):\n  ${bad.join("\n  ")}`);
  process.exit(1);
}
if (excepted.length > 0) {
  console.log(`Dev-tool license exceptions (${excepted.length}):\n  ${excepted.join("\n  ")}`);
}
console.log("License check passed.");
