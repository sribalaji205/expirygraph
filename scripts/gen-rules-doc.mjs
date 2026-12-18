// Writes docs/rules.md from the built core package. Run after `bun run build`.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RULE_CATALOG } from "../packages/core/dist/index.js";
import { renderRulesDoc } from "./rules-doc.mjs";

const out = fileURLToPath(new URL("../docs/rules.md", import.meta.url));
writeFileSync(out, renderRulesDoc(RULE_CATALOG));
console.log(`Wrote ${out} (${RULE_CATALOG.length} rules)`);
