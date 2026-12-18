import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { packedManifestProblems, publishOrder, readPackages } from "../scripts/release-plan.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "eg-release-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function writePackage(base: string, folder: string, manifest: Record<string, unknown>): void {
  mkdirSync(join(base, "packages", folder), { recursive: true });
  writeFileSync(join(base, "packages", folder, "package.json"), JSON.stringify(manifest));
}

describe("readPackages and publishOrder", () => {
  it("publishes every internal dependency first, including optional peers, for this repository", () => {
    const order = publishOrder(readPackages(ROOT)).map((p) => p.name);
    const index = (name: string) => order.indexOf(name);
    expect(order).toHaveLength(8);
    expect(index("@expirygraph/core")).toBe(0);
    expect(index("@expirygraph/sdk")).toBeLessThan(index("@expirygraph/mcp-server"));
    expect(index("@expirygraph/mcp-server")).toBeLessThan(index("expirygraph"));
    expect(index("@expirygraph/analyzer-typescript")).toBeLessThan(index("expirygraph"));
  });

  it("skips private packages and ignores third-party dependencies", () => {
    const base = join(dir, "skip");
    writePackage(base, "a", { name: "a", version: "1.0.0", dependencies: { zod: "^4", b: "workspace:*" } });
    writePackage(base, "b", { name: "b", version: "1.0.0" });
    writePackage(base, "c", { name: "c", version: "1.0.0", private: true, dependencies: { a: "workspace:*" } });
    const packages = readPackages(base);
    expect(packages.map((p) => p.name).sort()).toEqual(["a", "b"]);
    expect(publishOrder(packages).map((p) => p.name)).toEqual(["b", "a"]);
  });

  it("refuses a dependency cycle instead of publishing in a broken order", () => {
    const base = join(dir, "cycle");
    writePackage(base, "x", { name: "x", version: "1.0.0", dependencies: { y: "workspace:*" } });
    writePackage(base, "y", { name: "y", version: "1.0.0", peerDependencies: { x: "workspace:*" } });
    expect(() => publishOrder(readPackages(base))).toThrow(/cycle/);
  });
});

describe("packedManifestProblems", () => {
  const expected = { name: "expirygraph", version: "0.1.0" };

  it("accepts a manifest with real versions", () => {
    const packed = {
      name: "expirygraph",
      version: "0.1.0",
      dependencies: { "@expirygraph/core": "0.1.0", commander: "15.1.0" },
      peerDependencies: { "@expirygraph/mcp-server": "0.1.0" },
      devDependencies: { "@expirygraph/mcp-server": "workspace:*" },
    };
    expect(packedManifestProblems(packed, expected)).toEqual([]);
  });

  it("reports unresolved workspace ranges and mismatched name or version", () => {
    const packed = {
      name: "other",
      version: "0.2.0",
      dependencies: { "@expirygraph/core": "workspace:*" },
      optionalDependencies: { "@expirygraph/sdk": "workspace:^" },
    };
    expect(packedManifestProblems(packed, expected)).toEqual([
      "name is other, expected expirygraph",
      "version is 0.2.0, expected 0.1.0",
      'dependencies.@expirygraph/core is still "workspace:*"',
      'optionalDependencies.@expirygraph/sdk is still "workspace:^"',
    ]);
  });
});
