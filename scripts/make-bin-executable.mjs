// tsc does not set the executable bit; npm sets it on install, but local
// runs of the built bins (CLI and MCP server) need it too.
import { chmodSync } from "node:fs";

for (const pkg of ["cli", "mcp-server"]) {
  chmodSync(new URL(`../packages/${pkg}/dist/bin.js`, import.meta.url), 0o755);
}
