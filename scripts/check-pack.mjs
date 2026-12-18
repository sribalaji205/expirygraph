// Checks what each publishable package would put in its npm tarball, without
// publishing anything. Run after `bun run build`.
//
// For every non-private package in packages/ it runs `npm pack --dry-run --json`
// and asserts that:
//   - the tarball has package.json, README.md, LICENSE and every file the
//     manifest points at (main, types, exports, bin);
//   - nothing from sources, tests or fixtures leaks in, and no env files,
//     build info or local config;
//   - the manifest has the metadata npm users rely on (Apache-2.0 license,
//     repository with its directory, homepage, bugs, engines, a `files`
//     whitelist, public publishConfig);
//   - every `workspace:` dependency names another publishable package here
//     (Bun rewrites those to real versions when it packs a release).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const FORBIDDEN = [
  /(^|\/)src\//,
  /(^|\/)tests?\//,
  /(^|\/)__tests__\//,
  /(^|\/)fixtures\//,
  /\.test\.[cm]?[jt]s$/,
  /\.spec\.[cm]?[jt]s$/,
  /(^|\/)\.env/,
  /\.tsbuildinfo$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)\.DS_Store$/,
];

const packages = readdirSync(join(root, "packages"), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => {
    const dir = join(root, "packages", d.name);
    return { name: d.name, dir, manifest: JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) };
  })
  .filter((p) => p.manifest.private !== true);

const publishable = new Set(packages.map((p) => p.manifest.name));
let failures = 0;

function targets(manifest) {
  const out = new Set();
  const add = (v) => {
    if (typeof v === "string") out.add(v.replace(/^\.\//, ""));
    else if (v && typeof v === "object") for (const x of Object.values(v)) add(x);
  };
  add(manifest.main);
  add(manifest.types);
  add(manifest.exports);
  add(manifest.bin);
  return out;
}

for (const { name, dir, manifest } of packages) {
  const problems = [];
  const raw = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [pack] = JSON.parse(raw);
  const files = new Set(pack.files.map((f) => f.path));

  for (const required of ["package.json", "README.md", "LICENSE", ...targets(manifest)]) {
    if (!files.has(required)) problems.push(`missing ${required}`);
  }
  for (const file of files) {
    if (FORBIDDEN.some((re) => re.test(file))) problems.push(`must not ship ${file}`);
    if (!/^(package\.json|README\.md|LICENSE|dist\/.+)$/.test(file)) problems.push(`unexpected file ${file}`);
  }

  if (manifest.license !== "Apache-2.0") problems.push(`license is ${manifest.license}`);
  if (manifest.repository?.directory !== `packages/${name}`) problems.push("repository.directory is wrong");
  if (!manifest.repository?.url) problems.push("repository.url missing");
  if (!manifest.homepage) problems.push("homepage missing");
  if (!manifest.bugs?.url) problems.push("bugs.url missing");
  if (!manifest.engines?.node) problems.push("engines.node missing");
  if (!Array.isArray(manifest.files)) problems.push("files whitelist missing");
  if (manifest.publishConfig?.access !== "public") problems.push("publishConfig.access is not public");

  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
      if (String(range).startsWith("workspace:") && !publishable.has(dep)) {
        problems.push(`${field}.${dep} is a workspace package that is not published`);
      }
    }
  }

  if (problems.length > 0) failures += 1;
  const kb = (bytes) => `${(bytes / 1024).toFixed(1)} kB`;
  console.log(
    `${problems.length === 0 ? "ok  " : "FAIL"} ${manifest.name}@${manifest.version}: ${pack.entryCount} files, ${kb(pack.size)} packed, ${kb(pack.unpackedSize)} unpacked`,
  );
  for (const p of problems) console.log(`       ${p}`);
}

process.exit(failures === 0 ? 0 : 1);
