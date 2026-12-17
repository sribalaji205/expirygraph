import type { ConsumptionSemantics, Model, Operation, ResourceRequirement } from "../model/types.js";
import type { EffectiveExpiry } from "./effective-expiry.js";
import type { OperationTiming } from "./timeline.js";

const INF = Number.POSITIVE_INFINITY;

export type RequirementStatus =
  | "ok"
  | "violated"
  | "expired"
  | "unknown-expiry"
  | "unbounded"
  | "blocked-timing"
  | "missing-resource"
  | "invalid-contract";

/** Facts about one (operation, required resource) pair. Rules classify these. */
export interface RequirementCheck {
  readonly operationId: string;
  readonly resourceId: string;
  readonly semantics: ConsumptionSemantics;
  readonly semanticsAssumed: boolean;
  readonly condition?: string;
  readonly status: RequirementStatus;
  /** Latest instant the resource must be valid (`Infinity` if unbounded, `null` if not computable). */
  readonly requiredAt: number | null;
  /** Same, considering only the first attempt. */
  readonly requiredAtFirstAttempt: number | null;
  readonly earliestStart: number | null;
  readonly safetyBufferMs: number;
  readonly clockSkewToleranceMs: number;
  readonly effective?: EffectiveExpiry;
  readonly timing?: OperationTiming;
  /** `effectiveExpiresAt - (requiredAt + buffer + skew)`; > 0 passes. */
  readonly marginMs: number | null;
  /** Would the requirement pass with the resource's own expiry alone? */
  readonly passesWithOwnExpiry: boolean | null;
  readonly passesWithoutRetries: boolean | null;
  readonly passesWithoutQueue: boolean | null;
  readonly passesWithoutCheckpoint: boolean | null;
}

/** Offset from an attempt's start to the last instant the resource is needed. */
export function requiredOffset(op: Operation, req: ResourceRequirement): number | null {
  switch (req.semantics) {
    case "START_ONLY":
      return 0;
    case "ENTIRE_EXECUTION":
      return op.maxDurationMs;
    case "AT_CONSUMPTION":
      return req.consumptionAtMs ?? null;
    case "REPEATED_ACCESS": {
      let last: number | null = null;
      if (req.accessOffsetsMs && req.accessOffsetsMs.length > 0) last = Math.max(...req.accessOffsetsMs);
      if (req.accessIntervalMs !== undefined && req.accessIntervalMs > 0) {
        const byInterval =
          op.maxDurationMs === INF ? INF : Math.floor(op.maxDurationMs / req.accessIntervalMs) * req.accessIntervalMs;
        last = last === null ? byInterval : Math.max(last, byInterval);
      }
      return last;
    }
  }
}

function plus(a: number, b: number): number {
  return a === INF || b === INF ? INF : a + b;
}

/** Strict validity rule: valid at instant t iff t < expiry. */
function passes(requiredAt: number, extra: number, expiry: number): boolean {
  if (expiry === INF) return true;
  if (requiredAt === INF) return false;
  return requiredAt + extra < expiry;
}

export function checkRequirements(
  model: Model,
  now: number,
  effective: ReadonlyMap<string, EffectiveExpiry>,
  timing: ReadonlyMap<string, OperationTiming>,
  invalidRequirements: ReadonlySet<string>,
): RequirementCheck[] {
  const resourceIds = new Set(model.resources.map((r) => r.id));
  const skew = model.options.clockSkewToleranceMs;
  const checks: RequirementCheck[] = [];

  for (const op of model.workflow.operations) {
    const t = timing.get(op.id);
    const buffer = op.safetyBufferMs ?? model.options.defaultSafetyBufferMs;
    for (const req of op.requiredResources) {
      const base = {
        operationId: op.id,
        resourceId: req.id,
        semantics: req.semantics,
        semanticsAssumed: req.semanticsAssumed,
        ...(op.condition !== undefined ? { condition: op.condition } : {}),
        safetyBufferMs: buffer,
        clockSkewToleranceMs: skew,
        ...(t ? { timing: t } : {}),
      };
      const empty = {
        requiredAt: null,
        requiredAtFirstAttempt: null,
        earliestStart: null,
        marginMs: null,
        passesWithOwnExpiry: null,
        passesWithoutRetries: null,
        passesWithoutQueue: null,
        passesWithoutCheckpoint: null,
      };
      if (!resourceIds.has(req.id)) {
        checks.push({ ...base, ...empty, status: "missing-resource" });
        continue;
      }
      const eff = effective.get(req.id) as EffectiveExpiry;
      const withEff = { ...base, effective: eff };
      const offset = requiredOffset(op, req);
      if (invalidRequirements.has(`${op.id}\u0000${req.id}`) || offset === null) {
        checks.push({ ...withEff, ...empty, status: "invalid-contract" });
        continue;
      }
      if (!t || t.blocked) {
        checks.push({ ...withEff, ...empty, status: "blocked-timing" });
        continue;
      }
      const requiredAt = plus(t.lastAttemptStart, offset);
      const requiredAtFirstAttempt = plus(t.latestStart, offset);
      const extra = buffer + skew;
      const timed = { ...withEff, requiredAt, requiredAtFirstAttempt, earliestStart: t.earliestStart };

      const expiry = eff.effectiveExpiresAt;
      if (expiry === null) {
        checks.push({
          ...timed,
          status: "unknown-expiry",
          marginMs: null,
          passesWithOwnExpiry: null,
          passesWithoutRetries: null,
          passesWithoutQueue: null,
          passesWithoutCheckpoint: null,
        });
        continue;
      }
      const own = eff.ownExpiresAt;
      const counterfactuals = {
        passesWithOwnExpiry: own === null ? null : passes(requiredAt, extra, own),
        passesWithoutRetries: passes(requiredAtFirstAttempt, extra, expiry),
        passesWithoutQueue:
          requiredAt === INF ? null : passes(requiredAt - Math.min(t.toStart.queueMs, requiredAt), extra, expiry),
        passesWithoutCheckpoint:
          requiredAt === INF ? null : passes(requiredAt - Math.min(t.toStart.checkpointMs, requiredAt), extra, expiry),
      };
      const marginMs = expiry === INF ? INF : requiredAt === INF ? -INF : expiry - (requiredAt + extra);
      let status: RequirementStatus;
      if (expiry === INF) status = "ok";
      else if (expiry <= now + skew) status = "expired";
      else if (requiredAt === INF) status = "unbounded";
      else status = marginMs > 0 ? "ok" : "violated";
      checks.push({ ...timed, status, marginMs, ...counterfactuals });
    }
  }
  return checks;
}
