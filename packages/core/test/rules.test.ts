import { describe, expect, it } from "vitest";
import { analyzeModel, evaluateModel, validateWorkflow } from "../src/engine/validate.js";
import { normalizeModel } from "../src/model/schema.js";
import { BUILTIN_RULES, EG002, EG003, EG004, EG005 } from "../src/rules/builtin.js";
import { findRule, RULE_CATALOG } from "../src/rules/catalog.js";
import { overallVerdict, runRules } from "../src/rules/run.js";
import type { Rule, RuleContext } from "../src/rules/types.js";
import { clock, T0, videoExample } from "./helpers.js";

function ctxFor(input: unknown): RuleContext {
  const model = normalizeModel(input, { now: T0 });
  const a = analyzeModel(model, T0);
  return {
    model,
    now: T0,
    effective: a.effective,
    timing: a.timing,
    checks: a.checks,
    cycles: a.cycles,
    missing: a.missing,
  };
}

describe("rule catalog", () => {
  it("has EG001–EG010 with unique ids, codes and priorities", () => {
    expect(RULE_CATALOG.map((r) => r.id)).toEqual([
      "EG001",
      "EG002",
      "EG003",
      "EG004",
      "EG005",
      "EG006",
      "EG007",
      "EG008",
      "EG009",
      "EG010",
    ]);
    expect(new Set(RULE_CATALOG.map((r) => r.code)).size).toBe(10);
    expect(new Set(RULE_CATALOG.map((r) => r.priority)).size).toBe(10);
  });

  it("finds rules by id or code, case-insensitively", () => {
    expect(findRule("eg003")?.code).toBe("DEPENDENCY_EXPIRES_EARLIER");
    expect(findRule("queue_delay_exceeds_lifetime")?.id).toBe("EG004");
    expect(findRule("EG999")).toBeUndefined();
  });
});

describe("rules are independently testable", () => {
  it("EG003 and EG002 both fire for the video example; de-duplication keeps EG003", () => {
    const ctx = ctxFor(videoExample());
    expect(EG003.evaluate(ctx)).toHaveLength(1);
    expect(EG002.evaluate(ctx)).toHaveLength(1);
    expect(EG004.evaluate(ctx)).toHaveLength(0); // no queue delay declared
    const findings = runRules(BUILTIN_RULES, ctx);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.ruleId).toBe("EG003");
    expect(findings[0]?.evidence.suppressedRules).toEqual(["EG002"]);
  });

  it("EG005 does not fire without retries", () => {
    expect(EG005.evaluate(ctxFor(videoExample()))).toHaveLength(0);
  });

  it("rejects duplicate rule ids", () => {
    expect(() => runRules([EG002, EG002], ctxFor(videoExample()))).toThrow(/Duplicate rule id/);
  });
});

describe("custom rules", () => {
  const longQueueRule: Rule = {
    id: "CUSTOM001",
    code: "OPERATION_TOO_LONG",
    title: "Operation too long",
    description: "Flags operations whose maxDuration exceeds 1 hour.",
    priority: 500,
    evaluate: (ctx) =>
      ctx.model.workflow.operations
        .filter((o) => o.maxDurationMs > 3_600_000)
        .map((o) => ({
          dedupeKey: `custom:${o.id}`,
          severity: "warning" as const,
          verdict: "UNKNOWN" as const,
          operationId: o.id,
          message: `"${o.id}" may run longer than an hour.`,
          dependencyPath: [o.id],
          evidence: {},
          assumptions: [],
          remediation: { action: "BOUND_DURATION" as const, description: "Split the operation." },
        })),
  };

  it("runs alongside built-in rules", () => {
    const report = validateWorkflow(
      { resources: [], workflow: { id: "w", operations: [{ id: "big", maxDuration: "2h" }] } },
      { clock, extraRules: [longQueueRule] },
    );
    expect(report.findings.map((f) => f.ruleId)).toEqual(["CUSTOM001"]);
    expect(report.verdict).toBe("UNKNOWN");
  });

  it("can replace the rule set", () => {
    const model = normalizeModel(videoExample(), { now: T0 });
    const report = evaluateModel(model, { now: T0, rules: [EG002] });
    expect(report.findings.map((f) => f.ruleId)).toEqual(["EG002"]);
  });
});

describe("overallVerdict", () => {
  it("ignores info notes and ranks VIOLATION over UNKNOWN", () => {
    const base = {
      message: "",
      dependencyPath: [],
      evidence: {},
      assumptions: [],
      remediation: { action: "NONE" as const, description: "" },
    };
    expect(overallVerdict([])).toBe("VALID");
    expect(overallVerdict([{ ...base, ruleId: "X", code: "X", severity: "info", verdict: "VALID" }])).toBe("VALID");
    expect(overallVerdict([{ ...base, ruleId: "X", code: "X", severity: "warning", verdict: "UNKNOWN" }])).toBe(
      "UNKNOWN",
    );
    expect(
      overallVerdict([
        { ...base, ruleId: "X", code: "X", severity: "warning", verdict: "UNKNOWN" },
        { ...base, ruleId: "Y", code: "Y", severity: "error", verdict: "VIOLATION" },
      ]),
    ).toBe("VIOLATION");
  });
});
