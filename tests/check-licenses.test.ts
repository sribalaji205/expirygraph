import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "eg-licenses-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Writes a package into a Bun-style store: node_modules/.bun/<name>@<version>/node_modules/<name>. */
function storePackage(store: string, name: string, version: string, license: string): void {
  const pkg = join(store, `${name}@${version}`, "node_modules", name);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version, license }));
}

function run(nodeModules: string) {
  return spawnSync(process.execPath, ["scripts/check-licenses.mjs", nodeModules], { cwd: ROOT, encoding: "utf8" });
}

/** Writes a published (non-private) workspace package at <base>/packages/<name> with the given dependencies. */
function writePackage(base: string, name: string, dependencies: Record<string, string>): void {
  const pkg = join(base, "packages", name);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version: "0.0.0", dependencies }));
}

/** Runs the checker with <base> as the repository root (its packages/ and node_modules/). */
function runIn(base: string) {
  return spawnSync(process.execPath, [join(ROOT, "scripts/check-licenses.mjs"), "node_modules"], {
    cwd: base,
    encoding: "utf8",
  });
}

describe("check-licenses", () => {
  it("checks every version in the Bun store, not only the hoisted one", () => {
    const nm = join(dir, "two-versions", "node_modules");
    const store = join(nm, ".bun");
    storePackage(store, "lib", "2.0.0", "MIT");
    storePackage(store, "lib", "1.0.0", "GPL-3.0-only");
    // Bun's hoisted view links only one version per name.
    const hoisted = join(store, "node_modules", "lib");
    mkdirSync(hoisted, { recursive: true });
    writeFileSync(join(hoisted, "package.json"), JSON.stringify({ name: "lib", version: "2.0.0", license: "MIT" }));
    const r = run(nm);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("lib@1.0.0: GPL-3.0-only");
  });

  it("allows a dev-tool exception that no published package depends on", () => {
    const base = join(dir, "exception-dev-only");
    const store = join(base, "node_modules", ".bun");
    storePackage(store, "@iconify-json/simple-icons", "1.2.107", "CC0-1.0");
    storePackage(store, "a", "1.0.0", "MIT");
    writePackage(base, "pub", { a: "1.0.0" });
    const r = runIn(base);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("@iconify-json/simple-icons@1.2.107: CC0-1.0 public-domain dedication");
  });

  it("rejects a dev-tool exception that a published package depends on", () => {
    const base = join(dir, "exception-shipped");
    const store = join(base, "node_modules", ".bun");
    storePackage(store, "@iconify-json/simple-icons", "1.2.107", "CC0-1.0");
    writePackage(base, "pub", { "@iconify-json/simple-icons": "1.2.107" });
    const r = runIn(base);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      "@iconify-json/simple-icons: license exception is for dev tooling only, but it is a runtime dependency of a published package",
    );
  });

  it("passes when every stored version is permissive", () => {
    const nm = join(dir, "ok", "node_modules");
    const store = join(nm, ".bun");
    storePackage(store, "a", "1.0.0", "MIT");
    storePackage(store, "a", "2.0.0", "Apache-2.0");
    const r = run(nm);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Checked 2 packages");
  });
});
