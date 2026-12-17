import { LimitExceededError } from "../errors.js";
import { type ModelInput, normalizeModel, type OperationInput, type ResourceInput } from "../model/schema.js";
import type { Finding, Model, Verdict } from "../model/types.js";
import { BUILTIN_RULES } from "../rules/builtin.js";
import { overallVerdict, runRules } from "../rules/run.js";
import type { CheckpointContext, CycleInfo, MissingReference, Rule, RuleContext } from "../rules/types.js";
import { type Limits, resolveLimits } from "../security/limits.js";
import { type Clock, systemClock } from "../time/clock.js";
import { formatTimestamp } from "../time/timestamp.js";
import { computeEffectiveExpiries, type EffectiveExpiry } from "./effective-expiry.js";
import { checkRequirements, type RequirementCheck } from "./requirements.js";
import { computeTimeline, type OperationTiming } from "./timeline.js";

export interface ValidateOptions {
  /** Time source. Defaults to the system clock; tests pass a fixed clock. */
  readonly clock?: Clock;
  readonly limits?: Partial<Limits>;
  /** Replaces the rule set entirely. */
  readonly rules?: readonly Rule[];
  /** Added after the built-in (or replaced) rules. */
  readonly extraRules?: readonly Rule[];
}

export interface TimelineEntry {
  readonly id: string;
  readonly blocked: boolean;
  readonly earliestStart: string | null;
  readonly latestStart: string | null;
  readonly latestEnd: string | null;
  readonly latestEndUnbounded: boolean;
  readonly attempts: number | null;
}

export interface ResourceEntry {
  readonly id: string;
  readonly status: EffectiveExpiry["status"];
  readonly ownExpiresAt: string | null;
  readonly effectiveExpiresAt: string | null;
  readonly boundBy: readonly string[];
}

export interface ValidationReport {
  readonly verdict: Verdict;
  readonly workflowId: string;
  readonly evaluatedAt: string;
  readonly workflowStartAt: string;
  readonly findings: readonly Finding[];
  readonly summary: {
    readonly violations: number;
    readonly unknowns: number;
    readonly notes: number;
    readonly requirementsChecked: number;
  };
  readonly executionOrder: readonly string[];
  readonly timeline: readonly TimelineEntry[];
  readonly resources: readonly ResourceEntry[];
}

/** Internal analysis, exposed for SDK/CLI layers and custom tooling. */
export interface Analysis {
  readonly model: Model;
  readonly now: number;
  readonly effective: ReadonlyMap<string, EffectiveExpiry>;
  readonly timing: ReadonlyMap<string, OperationTiming>;
  readonly order: readonly string[];
  readonly checks: readonly RequirementCheck[];
  readonly cycles: readonly CycleInfo[];
  readonly missing: readonly MissingReference[];
}

const isoOrNull = (ms: number | null): string | null =>
  ms === null || !Number.isFinite(ms) ? null : formatTimestamp(ms);

/** Computes every fact about a normalized model. Pure and deterministic. */
export function analyzeModel(model: Model, now: number, limits?: Partial<Limits>): Analysis {
  const lim = resolveLimits(limits);
  const eff = computeEffectiveExpiries(model.resources);
  const tl = computeTimeline(model.workflow);
  const depth = Math.max(eff.depth, tl.depth);
  if (depth > lim.maxGraphDepth) throw new LimitExceededError("maxGraphDepth", lim.maxGraphDepth, depth);

  const resourceIds = new Set(model.resources.map((r) => r.id));
  const missing: MissingReference[] = [
    ...eff.missing.map(([from, id]) => ({ kind: "resource-dependency" as const, from, missingId: id })),
    ...tl.missing.map(([from, id]) => ({ kind: "operation-dependency" as const, from, missingId: id })),
    ...model.workflow.operations.flatMap((o) =>
      o.requiredResources
        .filter((r) => !resourceIds.has(r.id))
        .map((r) => ({ kind: "required-resource" as const, from: o.id, missingId: r.id })),
    ),
    ...tl.missingCheckpointTargets.map(([from, id]) => ({ kind: "checkpoint-target" as const, from, missingId: id })),
  ];
  const cycles: CycleInfo[] = [
    ...eff.cycles.map((ids) => ({ graph: "resource" as const, ids })),
    ...tl.cycles.map((ids) => ({ graph: "operation" as const, ids })),
  ];

  const invalid = new Set(
    model.contractIssues
      .filter((i) => i.severity === "error" && i.operationId !== undefined && i.resourceId !== undefined)
      .map((i) => `${i.operationId}\u0000${i.resourceId}`),
  );
  const checks = checkRequirements(model, now, eff.byId, tl.byId, invalid);
  return { model, now, effective: eff.byId, timing: tl.byId, order: tl.order, checks, cycles, missing };
}

function buildReport(analysis: Analysis, findings: readonly Finding[]): ValidationReport {
  const { model } = analysis;
  return {
    verdict: overallVerdict(findings),
    workflowId: model.workflow.id,
    evaluatedAt: formatTimestamp(analysis.now),
    workflowStartAt: formatTimestamp(model.workflow.startAt),
    findings,
    summary: {
      violations: findings.filter((f) => f.verdict === "VIOLATION" && f.severity !== "info").length,
      unknowns: findings.filter((f) => f.verdict === "UNKNOWN").length,
      notes: findings.filter((f) => f.verdict === "VALID").length,
      requirementsChecked: analysis.checks.length,
    },
    executionOrder: analysis.order,
    timeline: model.workflow.operations.map((o) => {
      const t = analysis.timing.get(o.id) as OperationTiming;
      return {
        id: o.id,
        blocked: t.blocked !== null,
        earliestStart: t.blocked ? null : isoOrNull(t.earliestStart),
        latestStart: t.blocked ? null : isoOrNull(t.latestStart),
        latestEnd: t.blocked ? null : isoOrNull(t.latestEnd),
        latestEndUnbounded: !t.blocked && t.latestEnd === Number.POSITIVE_INFINITY,
        attempts: Number.isFinite(t.attempts) ? t.attempts : null,
      };
    }),
    resources: model.resources.map((r) => {
      const e = analysis.effective.get(r.id) as EffectiveExpiry;
      return {
        id: r.id,
        status: e.status,
        ownExpiresAt: isoOrNull(e.ownExpiresAt),
        effectiveExpiresAt: isoOrNull(e.effectiveExpiresAt),
        boundBy: e.boundBy,
      };
    }),
  };
}

function rulesFrom(options: ValidateOptions): readonly Rule[] {
  return [...(options.rules ?? BUILTIN_RULES), ...(options.extraRules ?? [])];
}

/** Evaluates an already-normalized model. */
export function evaluateModel(
  model: Model,
  options: ValidateOptions & { readonly now?: number; readonly checkpoint?: CheckpointContext } = {},
): ValidationReport {
  const now = options.now ?? (options.clock ?? systemClock).now();
  const analysis = analyzeModel(model, now, options.limits);
  const ctx: RuleContext = {
    model,
    now,
    effective: analysis.effective,
    timing: analysis.timing,
    checks: analysis.checks,
    cycles: analysis.cycles,
    missing: analysis.missing,
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
  };
  return buildReport(analysis, runRules(rulesFrom(options), ctx));
}

/**
 * Validates an untrusted workflow model (resources + workflow + options).
 * Throws `InputValidationError` or `LimitExceededError` for invalid input;
 * everything else is reported as findings.
 */
export function validateWorkflow(input: ModelInput | unknown, options: ValidateOptions = {}): ValidationReport {
  const now = (options.clock ?? systemClock).now();
  const model = normalizeModel(input, { now, ...(options.limits ? { limits: options.limits } : {}) });
  return evaluateModel(model, { ...options, now });
}

/** Validates a single operation against a set of resources. */
export function validateOperation(
  operation: OperationInput,
  resources: readonly ResourceInput[],
  options: ValidateOptions & { readonly startAt?: number | string; readonly modelOptions?: ModelInput["options"] } = {},
): ValidationReport {
  return validateWorkflow(
    {
      version: 1,
      resources: [...resources],
      workflow: {
        id: "single-operation",
        ...(options.startAt !== undefined ? { startAt: options.startAt } : {}),
        operations: [operation],
      },
      ...(options.modelOptions ? { options: options.modelOptions } : {}),
    },
    options,
  );
}
