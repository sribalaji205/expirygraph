import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import type { ResourceInput } from "@expirygraph/core";
import { analyzeText, PATTERNS } from "./patterns.js";
import type {
  AnalyzeOptions,
  AnalyzerFact,
  AnalyzerReport,
  CoverageLimitation,
  OperationHint,
  ResourceFact,
  SkippedFile,
  SourceInput,
} from "./types.js";
import { formatDuration } from "./values.js";

const EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "out"]);
const DEFAULT_MAX_FILES = 10_000;
const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

export const SCOPE =
  "Pattern-based: only the listed call shapes are recognised, inside a single file, without type information. " +
  "Values computed at runtime, values from other files, wrappers around the listed APIs and other libraries are not " +
  "analysed. Facts are what the source states; they do not prove what happens at runtime.";

function toPosix(p: string): string {
  return sep === "/" ? p : p.split(sep).join("/");
}

interface Walk {
  readonly files: string[];
  readonly skipped: SkippedFile[];
  truncated: boolean;
}

function walk(root: string, target: string, w: Walk, maxFiles: number): void {
  const rel = toPosix(relative(root, target)) || ".";
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(target);
  } catch {
    w.skipped.push({ file: rel, reason: "not found or not readable" });
    return;
  }
  if (st.isSymbolicLink()) {
    w.skipped.push({ file: rel, reason: "symbolic link (not followed)" });
    return;
  }
  if (st.isDirectory()) {
    let entries: string[];
    try {
      entries = readdirSync(target).sort();
    } catch {
      w.skipped.push({ file: rel, reason: "directory not readable" });
      return;
    }
    for (const name of entries) {
      if (w.truncated) return;
      const full = join(target, name);
      if (SKIP_DIRS.has(name)) continue;
      let child: ReturnType<typeof lstatSync>;
      try {
        child = lstatSync(full);
      } catch {
        continue;
      }
      if (child.isDirectory() || child.isSymbolicLink() || EXTENSIONS.has(extname(name).toLowerCase())) {
        walk(root, full, w, maxFiles);
      }
    }
    return;
  }
  if (!st.isFile()) return;
  if (!EXTENSIONS.has(extname(target).toLowerCase()) || /\.d\.[cm]?ts$/i.test(target)) {
    w.skipped.push({ file: rel, reason: "not a TypeScript or JavaScript source file" });
    return;
  }
  if (w.files.length >= maxFiles) {
    w.truncated = true;
    return;
  }
  w.files.push(target);
}

function mergeResources(facts: readonly AnalyzerFact[]): ResourceInput[] {
  const byId = new Map<string, ResourceFact[]>();
  for (const f of facts) {
    if (f.kind !== "resource") continue;
    const list = byId.get(f.resourceId) ?? [];
    list.push(f);
    byId.set(f.resourceId, list);
  }
  const resources: ResourceInput[] = [];
  for (const [id, list] of byId) {
    // Several writes of the same Redis key: the shortest stated lifetime is the safe one to model.
    const relative = list.filter((f) => f.ttlMs !== undefined).sort((a, b) => (a.ttlMs ?? 0) - (b.ttlMs ?? 0));
    const absolute = list
      .filter((f) => f.expiresAtMs !== undefined)
      .sort((a, b) => (a.expiresAtMs ?? 0) - (b.expiresAtMs ?? 0));
    const first = relative[0] ?? absolute[0];
    if (!first) continue;
    const where = list.map((f) => `${f.file}:${f.line}`).join(", ");
    const detail = `analyzer ${first.pattern} at ${where}`.slice(0, 256);
    resources.push({
      id,
      type: first.resourceType,
      ...(relative[0]?.ttlMs !== undefined
        ? { ttl: formatDuration(relative[0].ttlMs) }
        : { expiresAt: new Date(absolute[0]?.expiresAtMs ?? 0).toISOString() }),
      provenance: { source: "inferred", detail },
      metadata: { certainty: first.certainty, valueSource: first.source },
    });
  }
  return resources.sort((a, b) => a.id.localeCompare(b.id));
}

function hints(facts: readonly AnalyzerFact[]): OperationHint[] {
  const out: OperationHint[] = [];
  for (const f of facts) {
    const from = { file: f.file, line: f.line, column: f.column, pattern: f.pattern };
    if (f.kind === "queue-delay") {
      out.push({
        operationId: f.operationId,
        queueDelay: { min: formatDuration(f.minDelayMs) },
        ...(f.carriesResources.length > 0 ? { requiredResources: f.carriesResources } : {}),
        from,
      });
    } else if (f.kind === "timeout") {
      out.push({ operationId: f.operationId, maxDuration: formatDuration(f.maxDurationMs), from });
    }
  }
  return out;
}

function report(
  filesScanned: number,
  skipped: SkippedFile[],
  facts: AnalyzerFact[],
  limitations: CoverageLimitation[],
): AnalyzerReport {
  return {
    schemaVersion: 1,
    tool: "expirygraph-analyzer-typescript",
    filesScanned,
    filesSkipped: skipped,
    patterns: PATTERNS,
    facts,
    limitations,
    config: { version: 1, resources: mergeResources(facts) },
    operationHints: hints(facts),
    scope: SCOPE,
  };
}

/** Analyses in-memory sources (no file system access). */
export function analyzeSources(sources: readonly SourceInput[]): AnalyzerReport {
  const facts: AnalyzerFact[] = [];
  const limitations: CoverageLimitation[] = [];
  for (const s of sources) {
    const r = analyzeText(s.file, s.text);
    facts.push(...r.facts);
    limitations.push(...r.limitations);
  }
  return report(sources.length, [], facts, limitations);
}

/**
 * Analyses files and directories (recursively; node_modules, dist, build and
 * .git are skipped; symbolic links are not followed). Paths in the report are
 * relative to `options.root` (default: the current working directory).
 */
export function analyzePaths(paths: readonly string[], options: AnalyzeOptions = {}): AnalyzerReport {
  const root = resolve(options.root ?? process.cwd());
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const w: Walk = { files: [], skipped: [], truncated: false };
  for (const p of paths) walk(root, resolve(root, p), w, maxFiles);
  const unique = [...new Set(w.files)];
  const facts: AnalyzerFact[] = [];
  const limitations: CoverageLimitation[] = [];
  let scanned = 0;
  for (const file of unique) {
    const rel = toPosix(relative(root, file));
    const size = lstatSync(file).size;
    if (size > maxBytes) {
      w.skipped.push({ file: rel, reason: `larger than ${maxBytes} bytes` });
      continue;
    }
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      w.skipped.push({ file: rel, reason: "not readable" });
      continue;
    }
    const r = analyzeText(rel, text);
    scanned += 1;
    facts.push(...r.facts);
    limitations.push(...r.limitations);
  }
  if (w.truncated) w.skipped.push({ file: ".", reason: `stopped after ${maxFiles} files (maxFiles)` });
  return report(scanned, w.skipped, facts, limitations);
}
