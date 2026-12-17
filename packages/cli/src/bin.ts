#!/usr/bin/env node
import { main } from "./main.js";

// When the reader of our output goes away (`expirygraph check x | head -1`),
// writes fail with EPIPE. That is not an error of the check: stop writing and
// keep the real exit code instead of crashing with a stack trace.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") return;
  process.stderr.write("error: cannot write output\n");
  process.exitCode = 2;
});

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.stderr.write("error: unexpected failure\n");
    process.exitCode = 2;
  },
);
