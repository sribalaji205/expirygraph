// tsc does not set the executable bit; npm sets it on install, but local
// runs of packages/cli/dist/bin.js need it too.
import { chmodSync } from "node:fs";

chmodSync(new URL("../packages/cli/dist/bin.js", import.meta.url), 0o755);
