import { type Finding, redactText, type ValidationReport, type Verdict } from "@expirygraph/core";
import { duration, offsetFrom, redactDeep, type Style } from "./style.js";
import { VERSION } from "./version.js";

/** Version of the JSON report shape. Bumped only for breaking changes. */
export const REPORT_SCHEMA_VERSION = 1;

export const EXIT = Object.freeze({
  PASS: 0,
  VIOLATION: 1,
  ERROR: 2,
  INCONCLUSIVE: 3,
});

/** Exit code for a verdict. UNKNOWN passes only when `failOnUnknown` is false. */
export function exitCodeFor(verdict: Verdict, failOnUnknown: boolean): number {
  if (verdict === "VIOLATION") return EXIT.VIOLATION;
  if (verdict === "UNKNOWN") return failOnUnknown ? EXIT.INCONCLUSIVE : EXIT.PASS;
  return EXIT.PASS;
}

export interface ReportContext {
  readonly file: string;
  readonly format: "yaml" | "json";
  readonly kind: "workflow" | "checkpoint";
  readonly failOnUnknown: boolean;
}

/** Stable machine-readable report (`schemaVersion` 1). Every string is redacted. */
export function jsonReport(report: ValidationReport, ctx: ReportContext): Record<string, unknown> {
  return redactDeep({
    schemaVersion: REPORT_SCHEMA_VERSION,
    tool: { name: "expirygraph", version: VERSION },
    input: { file: ctx.file, format: ctx.format, kind: ctx.kind },
    verdict: report.verdict,
    exitCode: exitCodeFor(report.verdict, ctx.failOnUnknown),
    failOnUnknown: ctx.failOnUnknown,
    workflowId: report.workflowId,
    evaluatedAt: report.evaluatedAt,
    workflowStartAt: report.workflowStartAt,
    summary: report.summary,
    findings: report.findings,
    executionOrder: report.executionOrder,
    timeline: report.timeline,
    resources: report.resources,
  });
}

const GROUPS: readonly { verdict: Verdict; title: string }[] = [
  { verdict: "VIOLATION", title: "Violations" },
  { verdict: "UNKNOWN", title: "Unknown (not enough information)" },
  { verdict: "VALID", title: "Notes" },
];

function verdictLabel(verdict: Verdict, style: Style): string {
  if (verdict === "VIOLATION") return style.bold(style.red("VIOLATION"));
  if (verdict === "UNKNOWN") return style.bold(style.yellow("UNKNOWN"));
  return style.bold(style.green("VALID"));
}

function findingLines(f: Finding, startMs: number, style: Style): string[] {
  const e = f.evidence;
  const head = `${style.bold(`${f.ruleId} ${f.code}`)} ${style.dim(`[${f.severity}]`)}`;
  const lines = [`  ${head}`];
  const where = [
    f.resourceId ? `resource ${f.resourceId}` : null,
    f.operationId ? `operation ${f.operationId}` : null,
  ].filter((x): x is string => x !== null);
  if (where.length > 0) lines.push(`    ${where.join(" · ")}`);
  lines.push(`    ${redactText(f.message)}`);

  const times: string[] = [];
  if (e.requiredAt !== undefined) times.push(`needed until ${offsetFrom(startMs, e.requiredAt)}`);
  if (e.effectiveExpiresAt !== undefined) times.push(`expires ${offsetFrom(startMs, e.effectiveExpiresAt)}`);
  if (e.boundedBy) times.push(`bounded by ${e.boundedBy}`);
  if (times.length > 0) lines.push(`    ${times.join(" · ")}`);

  const numbers: string[] = [];
  if (e.availableLifetimeMs !== undefined && e.availableLifetimeMs !== null) {
    numbers.push(
      e.availableLifetimeMs < 0
        ? `available none (already expired ${duration(-e.availableLifetimeMs)} before the start)`
        : `available ${duration(e.availableLifetimeMs)}`,
    );
  }
  if (e.requiredLifetimeMs !== undefined && e.requiredLifetimeMs !== null) {
    numbers.push(`required ${duration(e.requiredLifetimeMs)}`);
  }
  if (e.deficitMs !== undefined && e.deficitMs !== null && e.deficitMs > 0) {
    numbers.push(style.red(`deficit ${duration(e.deficitMs)}`));
  }
  if (numbers.length > 0) lines.push(`    ${numbers.join(" · ")}`);

  if (f.dependencyPath.length > 1) lines.push(`    path: ${f.dependencyPath.join(" -> ")}`);
  for (const a of f.assumptions) lines.push(`    ${style.dim(`assumes: ${redactText(a)}`)}`);
  if (f.remediation.action !== "NONE") {
    lines.push(`    fix (${f.remediation.action}): ${redactText(f.remediation.description)}`);
  }
  if (e.suppressedRules && e.suppressedRules.length > 0) {
    lines.push(`    ${style.dim(`also matched: ${e.suppressedRules.join(", ")}`)}`);
  }
  return lines;
}

/** Human-readable report for terminals and CI logs. */
export function textReport(report: ValidationReport, ctx: ReportContext, style: Style): string {
  const startMs = Date.parse(report.workflowStartAt);
  const s = report.summary;
  const out: string[] = [];
  out.push(
    `${style.bold("ExpiryGraph")} ${ctx.kind === "checkpoint" ? "checkpoint" : "workflow"} ${report.workflowId}`,
  );
  out.push(style.dim(`  file ${ctx.file} · evaluated ${report.evaluatedAt} · starts ${report.workflowStartAt}`));
  out.push("");
  for (const group of GROUPS) {
    const items = report.findings.filter((f) => f.verdict === group.verdict);
    if (items.length === 0) continue;
    out.push(`${verdictLabel(group.verdict, style)} ${style.bold(`${group.title} (${items.length})`)}`);
    for (const f of items) {
      out.push(...findingLines(f, startMs, style));
      out.push("");
    }
  }
  if (report.findings.length === 0) {
    out.push("  No findings.");
    out.push("");
  }
  const code = exitCodeFor(report.verdict, ctx.failOnUnknown);
  out.push(
    `Result: ${verdictLabel(report.verdict, style)} · ${s.violations} violation(s), ${s.unknowns} unknown, ` +
      `${s.requirementsChecked} requirement(s) checked · exit ${code}`,
  );
  if (report.verdict === "UNKNOWN" && !ctx.failOnUnknown) {
    out.push(style.dim("  UNKNOWN findings do not fail this run (--no-fail-on-unknown)."));
  }
  if (report.verdict === "VALID") {
    out.push(
      style.dim(
        "  VALID means the declared lifetimes fit under the model's assumptions, not that access will succeed.",
      ),
    );
  }
  return `${out.join("\n")}\n`;
}
