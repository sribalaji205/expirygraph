import type { Finding, Verdict } from "../model/types.js";
import type { FindingDraft, Rule, RuleContext } from "./types.js";

const VERDICT_RANK: Record<Verdict, number> = { VIOLATION: 0, UNKNOWN: 1, VALID: 2 };

/**
 * Runs every rule and de-duplicates findings that describe the same failure
 * (same `dedupeKey`): the rule with the lowest priority number wins, and the
 * suppressed rule ids are recorded in `evidence.suppressedRules`.
 * Output order is deterministic.
 */
export function runRules(rules: readonly Rule[], ctx: RuleContext): Finding[] {
  const ids = new Set<string>();
  for (const r of rules) {
    if (ids.has(r.id)) throw new Error(`Duplicate rule id "${r.id}".`);
    ids.add(r.id);
  }
  const best = new Map<string, { rule: Rule; draft: FindingDraft; order: number; suppressed: string[] }>();
  let order = 0;
  for (const r of rules) {
    for (const d of r.evaluate(ctx)) {
      const current = best.get(d.dedupeKey);
      if (!current) {
        best.set(d.dedupeKey, { rule: r, draft: d, order: order++, suppressed: [] });
      } else if (r.priority < current.rule.priority) {
        best.set(d.dedupeKey, {
          rule: r,
          draft: d,
          order: current.order,
          suppressed: [...current.suppressed, current.rule.id],
        });
      } else if (current.rule.id !== r.id) {
        current.suppressed.push(r.id);
      }
    }
  }

  const opIndex = new Map(ctx.model.workflow.operations.map((o, i) => [o.id, i]));
  const findings = [...best.values()].map(({ rule, draft, suppressed }) => {
    const { dedupeKey: _key, ...rest } = draft;
    const uniqueSuppressed = [...new Set(suppressed)].sort();
    const finding: Finding = {
      ruleId: rule.id,
      code: rule.code,
      ...rest,
      evidence: uniqueSuppressed.length > 0 ? { ...rest.evidence, suppressedRules: uniqueSuppressed } : rest.evidence,
    };
    return finding;
  });

  findings.sort(
    (a, b) =>
      VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] ||
      (a.operationId === undefined ? -1 : (opIndex.get(a.operationId) ?? -1)) -
        (b.operationId === undefined ? -1 : (opIndex.get(b.operationId) ?? -1)) ||
      a.ruleId.localeCompare(b.ruleId) ||
      (a.resourceId ?? "").localeCompare(b.resourceId ?? "") ||
      a.message.localeCompare(b.message),
  );
  return findings;
}

/** Overall verdict: any VIOLATION (not info) wins, then any UNKNOWN, else VALID. */
export function overallVerdict(findings: readonly Finding[]): Verdict {
  if (findings.some((f) => f.verdict === "VIOLATION" && f.severity !== "info")) return "VIOLATION";
  if (findings.some((f) => f.verdict === "UNKNOWN")) return "UNKNOWN";
  return "VALID";
}
