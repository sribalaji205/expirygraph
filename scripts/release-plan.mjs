// Pure release logic used by scripts/publish-packages.mjs and its tests:
// which packages are published, in which order, and whether a packed
// manifest is safe to publish. No side effects.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Internal dependency fields that must be published first. */
const ORDER_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];
/** Fields that end up in the published manifest and must hold real versions. */
const PUBLISHED_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];

/**
 * Reads the publishable (non-private) packages under <root>/packages.
 * @param {string} root
 * @returns {{ name: string, version: string, dir: string, internal: string[] }[]}
 */
export function readPackages(root) {
  const packages = [];
  for (const entry of readdirSync(join(root, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, "packages", entry.name);
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (manifest.private) continue;
    packages.push({ name: manifest.name, version: manifest.version, dir, manifest });
  }
  const names = new Set(packages.map((p) => p.name));
  return packages.map(({ manifest, ...p }) => ({
    ...p,
    internal: ORDER_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {}))
      .filter((dep) => names.has(dep) && dep !== p.name)
      .filter((dep, i, all) => all.indexOf(dep) === i),
  }));
}

/**
 * Orders packages so every internal dependency is published before the
 * packages that use it. Ties are broken by name, so the order is stable.
 * @template {{ name: string, internal: string[] }} P
 * @param {P[]} packages
 * @returns {P[]}
 */
export function publishOrder(packages) {
  const byName = new Map(packages.map((p) => [p.name, p]));
  const done = new Set();
  const visiting = new Set();
  const order = [];
  const visit = (p, path) => {
    if (done.has(p.name)) return;
    if (visiting.has(p.name)) throw new Error(`Dependency cycle between packages: ${[...path, p.name].join(" -> ")}`);
    visiting.add(p.name);
    for (const dep of [...p.internal].sort()) {
      const next = byName.get(dep);
      if (next) visit(next, [...path, p.name]);
    }
    visiting.delete(p.name);
    done.add(p.name);
    order.push(p);
  };
  for (const p of [...packages].sort((a, b) => a.name.localeCompare(b.name))) visit(p, []);
  return order;
}

/**
 * Problems that make a packed manifest unsafe to publish: a name or version
 * that differs from the source, or a `workspace:` range left unresolved.
 * @param {Record<string, any>} packed the package.json inside the tarball
 * @param {{ name: string, version: string }} expected
 * @returns {string[]}
 */
export function packedManifestProblems(packed, expected) {
  const problems = [];
  if (packed.name !== expected.name) problems.push(`name is ${packed.name}, expected ${expected.name}`);
  if (packed.version !== expected.version) problems.push(`version is ${packed.version}, expected ${expected.version}`);
  for (const field of PUBLISHED_FIELDS) {
    for (const [dep, range] of Object.entries(packed[field] ?? {})) {
      if (typeof range === "string" && range.startsWith("workspace:")) {
        problems.push(`${field}.${dep} is still "${range}"`);
      }
    }
  }
  return problems;
}
