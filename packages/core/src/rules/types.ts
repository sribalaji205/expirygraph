import type { EffectiveExpiry } from "../engine/effective-expiry.js";
import type { RequirementCheck } from "../engine/requirements.js";
import type { OperationTiming } from "../engine/timeline.js";
import type { Finding, Model } from "../model/types.js";

export interface MissingReference {
  readonly kind: "resource-dependency" | "operation-dependency" | "required-resource" | "checkpoint-target";
  readonly from: string;
  readonly missingId: string;
}

export interface CycleInfo {
  readonly graph: "resource" | "operation";
  readonly ids: readonly string[];
}

/** Context passed to a stale-checkpoint evaluation. */
export interface CheckpointContext {
  readonly id: string;
  readonly resumeAt: number;
  readonly resourceIds: ReadonlySet<string>;
}

/** Everything the engine computed. Rules only read it. */
export interface RuleContext {
  readonly model: Model;
  readonly now: number;
  readonly effective: ReadonlyMap<string, EffectiveExpiry>;
  readonly timing: ReadonlyMap<string, OperationTiming>;
  readonly checks: readonly RequirementCheck[];
  readonly cycles: readonly CycleInfo[];
  readonly missing: readonly MissingReference[];
  readonly checkpoint?: CheckpointContext;
}

/** A finding before the rule id and code are attached. */
export type FindingDraft = Omit<Finding, "ruleId" | "code"> & {
  /** Findings with the same key describe the same failure; the highest-priority rule wins. */
  readonly dedupeKey: string;
};

export interface Rule {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly description: string;
  /** Lower numbers win during de-duplication. Built-in rules use 10–100. */
  readonly priority: number;
  evaluate(ctx: RuleContext): readonly FindingDraft[];
}
