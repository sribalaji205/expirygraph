import type { Analysis, Model, RequirementCheck, ValidationReport } from "@expirygraph/core";
import { duration, offsetFrom, redactDeep, type Style, table } from "./style.js";

export interface RequirementRow {
  readonly operationId: string;
  readonly resourceId: string;
  readonly semantics: string;
  readonly neededUntil: string | null;
  readonly neededUntilUnbounded: boolean;
  readonly expiresAt: string | null;
  readonly marginMs: number | null;
  readonly status: RequirementCheck["status"];
}

const iso = (ms: number | null | undefined): string | null =>
  ms === null || ms === undefined || !Number.isFinite(ms) ? null : new Date(ms).toISOString();

function requirementRows(analysis: Analysis): RequirementRow[] {
  return analysis.checks.map((c) => ({
    operationId: c.operationId,
    resourceId: c.resourceId,
    semantics: c.semantics,
    neededUntil: iso(c.requiredAt),
    neededUntilUnbounded: c.requiredAt === Number.POSITIVE_INFINITY,
    expiresAt: iso(c.effective?.effectiveExpiresAt ?? null),
    marginMs: c.marginMs !== null && Number.isFinite(c.marginMs) ? c.marginMs : null,
    status: c.status,
  }));
}

export interface Simulation {
  readonly workflowId: string;
  readonly workflowStartAt: string;
  readonly executionOrder: readonly string[];
  readonly timeline: ValidationReport["timeline"];
  readonly resources: ValidationReport["resources"];
  readonly requirements: readonly RequirementRow[];
}

/** Collects the timeline facts behind a report. `analysis` is absent for checkpoint files. */
export function buildSimulation(report: ValidationReport, analyzed?: { model: Model; analysis: Analysis }): Simulation {
  return {
    workflowId: report.workflowId,
    workflowStartAt: report.workflowStartAt,
    executionOrder: report.executionOrder,
    timeline: report.timeline,
    resources: report.resources,
    requirements: analyzed ? requirementRows(analyzed.analysis) : [],
  };
}

export function simulationJson(sim: Simulation): Record<string, unknown> {
  return redactDeep({ schemaVersion: 1, kind: "simulation", ...sim });
}

/** Text tables: operations in execution order, resource expiries, and where each requirement lands. */
export function simulationText(sim: Simulation, style: Style): string {
  const start = Date.parse(sim.workflowStartAt);
  const at = (v: string | null, unbounded = false) => (unbounded ? "unbounded" : offsetFrom(start, v));
  const out: string[] = [];
  out.push(`${style.bold("ExpiryGraph simulation")} ${sim.workflowId}`);
  out.push(style.dim(`  times are offsets from the workflow start ${sim.workflowStartAt}`));
  out.push("");

  out.push(style.bold("Operations (execution order)"));
  const byId = new Map(sim.timeline.map((t) => [t.id, t]));
  const ordered = [
    ...sim.executionOrder.map((id) => byId.get(id)).filter((t) => t !== undefined),
    ...sim.timeline.filter((t) => !sim.executionOrder.includes(t.id)),
  ];
  out.push(
    ...table([
      ["operation", "earliest start", "latest start", "latest end", "attempts"],
      ...ordered.map((t) =>
        t.blocked
          ? [t.id, "blocked", "blocked", "blocked", "-"]
          : [
              t.id,
              at(t.earliestStart),
              at(t.latestStart),
              at(t.latestEnd, t.latestEndUnbounded),
              t.attempts === null ? "unbounded" : String(t.attempts),
            ],
      ),
    ]),
  );
  out.push("");

  out.push(style.bold("Resources"));
  out.push(
    ...table([
      ["resource", "status", "own expiry", "effective expiry", "bounded by"],
      ...sim.resources.map((r) => [
        r.id,
        r.status,
        r.status === "never" ? "never" : at(r.ownExpiresAt),
        r.status === "never" ? "never" : at(r.effectiveExpiresAt),
        r.boundBy.length > 1 ? r.boundBy.slice(1).join(" -> ") : "-",
      ]),
    ]),
  );
  out.push("");

  out.push(style.bold("Requirements"));
  if (sim.requirements.length === 0) {
    out.push("  (none modelled, or a checkpoint file: run `check` for its findings)");
  } else {
    out.push(
      ...table([
        ["operation", "resource", "semantics", "needed until", "expires", "margin", "status"],
        ...sim.requirements.map((r) => [
          r.operationId,
          r.resourceId,
          r.semantics,
          at(r.neededUntil, r.neededUntilUnbounded),
          at(r.expiresAt),
          r.marginMs === null ? "-" : duration(r.marginMs),
          r.status,
        ]),
      ]),
    );
  }
  return `${out.join("\n")}\n`;
}
