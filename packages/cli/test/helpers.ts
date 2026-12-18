import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";
import { type CliIO, main } from "../src/main.js";

/** Repository root (for examples/). */
export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const NOW = "2026-01-01T00:00:00Z";
export const NOW_MS = Date.parse(NOW);

export interface RunResult {
  readonly code: number;
  readonly out: string;
  readonly err: string;
}

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  readonly isTTY?: boolean;
  /** Stand-in for starting the MCP server; omitted means it is not available. */
  readonly startMcp?: CliIO["startMcp"];
  /** Analyzer loader; omitted means the analyzer is not available. */
  readonly loadAnalyzer?: CliIO["loadAnalyzer"];
}

/** Runs the CLI in-process with captured output and a fixed clock. */
export async function cli(args: readonly string[], opts: RunOptions = {}): Promise<RunResult> {
  let out = "";
  let err = "";
  const io: CliIO = {
    stdout: (t) => {
      out += t;
    },
    stderr: (t) => {
      err += t;
    },
    isTTY: opts.isTTY ?? false,
    env: opts.env ?? {},
    cwd: opts.cwd ?? ROOT,
    now: () => NOW_MS,
    ...(opts.startMcp ? { startMcp: opts.startMcp } : {}),
    ...(opts.loadAnalyzer ? { loadAnalyzer: opts.loadAnalyzer } : {}),
  };
  const code = await main(args, io);
  return { code, out, err };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fresh temporary directory, removed after the test. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "expirygraph-cli-"));
  dirs.push(dir);
  return dir;
}

/** Writes `content` to `name` inside a fresh temporary directory and returns the directory. */
export function withFile(name: string, content: string): string {
  const dir = tempDir();
  writeFileSync(join(dir, name), content, "utf8");
  return dir;
}

/** The specification's video-processing example as JSON text. */
export function videoJson(credentialTtl = "30m"): string {
  return JSON.stringify({
    version: 1,
    resources: [
      { id: "signing-credential", type: "aws-sts", ttl: credentialTtl },
      { id: "input-video", type: "s3-presigned-url", ttl: "60m", dependencies: ["signing-credential"] },
    ],
    workflow: {
      id: "video-processing",
      operations: [
        { id: "queue-wait", maxDuration: "25m" },
        { id: "preprocess", dependsOn: ["queue-wait"], maxDuration: "15m" },
        {
          id: "download",
          dependsOn: ["preprocess"],
          maxDuration: "10m",
          requiredResources: [{ id: "input-video", semantics: "START_ONLY" }],
        },
      ],
    },
  });
}

/** A workflow whose only resource has no declared expiry: the result is UNKNOWN. */
export const UNKNOWN_YAML = `version: 1
resources:
  - id: report-file
    type: temp-file
workflow:
  id: export
  operations:
    - id: upload
      maxDuration: 5m
      requiredResources:
        - id: report-file
          semantics: START_ONLY
`;
