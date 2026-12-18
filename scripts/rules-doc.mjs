// Renders docs/rules.md from the core rule catalog, so the rule reference on
// the docs site cannot drift from the code. tests/rules-doc.test.ts fails when
// the committed file differs; regenerate with `node scripts/gen-rules-doc.mjs`
// after `bun run build`.

/** @param {readonly {id: string, code: string, title: string, description: string, priority: number}[]} catalog */
export function renderRulesDoc(catalog) {
  const rows = catalog.map((r) => `| [${r.id}](#${r.id.toLowerCase()}) | \`${r.code}\` | ${r.title} |`);
  const sections = catalog.map((r) =>
    [
      `## ${r.id}`,
      "",
      `**\`${r.code}\`** · ${r.title}`,
      "",
      r.description,
      "",
      `Read it from the command line with \`expirygraph explain ${r.id}\`.`,
    ].join("\n"),
  );
  return [
    "# Validation rules",
    "",
    "<!-- Generated from RULE_CATALOG in packages/core by scripts/gen-rules-doc.mjs. Do not edit by hand. -->",
    "",
    "Every finding names the rule that produced it. When several rules describe the same failure, the most",
    "specific one is reported and the others are listed as also matched, so each root cause appears once.",
    "",
    "| Rule | Code | What it means |",
    "|---|---|---|",
    ...rows,
    "",
    ...sections.flatMap((s) => [s, ""]),
  ].join("\n");
}
