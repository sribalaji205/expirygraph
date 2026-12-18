import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RULE_CATALOG } from "@expirygraph/core";
import { describe, expect, it } from "vitest";
import { renderRulesDoc } from "../scripts/rules-doc.mjs";

describe("docs/rules.md", () => {
  it("matches the rule catalog (regenerate with node scripts/gen-rules-doc.mjs)", () => {
    const committed = readFileSync(fileURLToPath(new URL("../docs/rules.md", import.meta.url)), "utf8");
    expect(committed).toBe(renderRulesDoc(RULE_CATALOG));
  });

  it("lists every rule", () => {
    const committed = readFileSync(fileURLToPath(new URL("../docs/rules.md", import.meta.url)), "utf8");
    for (const rule of RULE_CATALOG) expect(committed).toContain(`## ${rule.id}`);
    expect(RULE_CATALOG.length).toBe(10);
  });
});
