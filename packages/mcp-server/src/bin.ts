#!/usr/bin/env node
import { fixedClock, parseTimestamp } from "@expirygraph/core";
import { serveStdio } from "./stdio.js";
import { VERSION } from "./version.js";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(
    "Usage: expirygraph-mcp [--now <ISO-8601>]\n\nServes the ExpiryGraph MCP tools over stdio (one session per process).\n  --now   pin the clock (for tests and reproducible examples)\n",
  );
  process.exit(0);
}
if (args.includes("--version")) {
  process.stdout.write(`${VERSION}\n`);
  process.exit(0);
}
const i = args.indexOf("--now");
let clock: ReturnType<typeof fixedClock> | undefined;
try {
  if (i >= 0) clock = fixedClock(parseTimestamp(args[i + 1] ?? ""));
} catch {
  process.stderr.write("expirygraph-mcp: --now needs an ISO-8601 timestamp\n");
  process.exit(2);
}

serveStdio(clock ? { clock } : {}).then(
  () => {
    process.exitCode = 0;
  },
  (error: unknown) => {
    process.stderr.write(`expirygraph-mcp: failed to start (${error instanceof Error ? error.name : "error"})\n`);
    process.exitCode = 1;
  },
);
