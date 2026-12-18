import type { RequirementCheck } from "../engine/requirements.js";
import type {
  ConsumptionSemantics,
  Evidence,
  Model,
  Recommendation,
  Remediation,
  Resource,
  Severity,
  Verdict,
} from "../model/types.js";
import { formatDuration } from "../time/duration.js";
import { formatTimestamp } from "../time/timestamp.js";
import type { FindingDraft, Rule, RuleContext } from "./types.js";

const INF = Number.POSITIVE_INFINITY;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function iso(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  return formatTimestamp(ms);
}

/** Instant relative to the workflow start, e.g. `+40m`. */
function rel(ctx: RuleContext, ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "an unknown time";
  if (ms === INF) return "an unbounded time";
  const d = ms - ctx.model.workflow.startAt;
  return d >= 0 ? `+${formatDuration(d)}` : `-${formatDuration(-d)}`;
}

const SEMANTICS_TEXT: Record<ConsumptionSemantics, string> = {
  START_ONLY: "START_ONLY: when its latest attempt starts",
  ENTIRE_EXECUTION: "ENTIRE_EXECUTION: until its latest attempt ends",
  AT_CONSUMPTION: "AT_CONSUMPTION: at the declared consumption point",
  REPEATED_ACCESS: "REPEATED_ACCESS: at its last modelled access",
};

function reqKey(c: RequirementCheck): string {
  return `req:${c.operationId}:${c.resourceId}`;
}

function assumptionsFor(c: RequirementCheck): string[] {
  const out: string[] = [];
  if (c.semanticsAssumed) {
    out.push(
      `Consumption semantics for "${c.resourceId}" in "${c.operationId}" were not declared; ENTIRE_EXECUTION was assumed.`,
    );
  }
  if (c.condition !== undefined) out.push(`Applies only when branch "${c.condition}" is taken.`);
  if (c.timing && c.timing.attempts > 1) {
    out.push("Retries are timed worst case: every failed attempt is assumed to run for its full maxDuration.");
  }
  for (const id of c.effective?.assumedCreatedAt ?? []) {
    out.push(`"${id}" has no createdAt; it is assumed to be issued at the workflow start.`);
  }
  for (const edge of c.effective?.assumedRelations ?? []) {
    out.push(`Dependency ${edge} has no declared relation; the strict BOUNDED_BY relation was assumed.`);
  }
  return out;
}

function lifetimeEvidence(ctx: RuleContext, c: RequirementCheck): Evidence {
  const expiry = c.effective?.effectiveExpiresAt ?? null;
  const extra = c.safetyBufferMs + c.clockSkewToleranceMs;
  const required = c.requiredAt === null ? null : c.requiredAt === INF ? INF : c.requiredAt + extra;
  const available = expiry === null ? null : expiry === INF ? INF : expiry - ctx.now;
  const requiredLifetime = required === null ? null : required === INF ? INF : required - ctx.now;
  const deficit =
    available === null || requiredLifetime === null || requiredLifetime === INF || available === INF
      ? null
      : Math.max(0, requiredLifetime - available);
  const t = c.timing;
  const finite = (v: number | null) => (v === null || !Number.isFinite(v) ? null : v);
  return {
    evaluatedAt: formatTimestamp(ctx.now),
    requiredAt: iso(c.requiredAt),
    effectiveExpiresAt: iso(expiry),
    ownExpiresAt: iso(c.effective?.ownExpiresAt ?? null),
    earliestRelevantAt: iso(c.earliestStart),
    latestRelevantAt: iso(c.requiredAt),
    availableLifetimeMs: finite(available),
    requiredLifetimeMs: finite(requiredLifetime),
    deficitMs: deficit,
    unbounded: c.requiredAt === INF || undefined,
    semantics: c.semantics,
    safetyBufferMs: c.safetyBufferMs,
    clockSkewToleranceMs: c.clockSkewToleranceMs,
    ...(t && !t.blocked
      ? {
          queueDelayMs: finite(t.toStart.queueMs) ?? undefined,
          approvalDelayMs: finite(t.toStart.approvalMs) ?? undefined,
          checkpointDelayMs: finite(t.toStart.checkpointMs) ?? undefined,
          retryWindowMs: finite(t.retryWindowMs) ?? undefined,
          attempts: Number.isFinite(t.attempts) ? t.attempts : undefined,
          operationPath: t.criticalPath,
        }
      : {}),
    ...(c.effective && c.effective.boundBy.length > 1
      ? { boundedBy: c.effective.boundBy[c.effective.boundBy.length - 1] }
      : {}),
    ...(c.condition !== undefined ? { condition: c.condition } : {}),
  };
}

function deficitText(ev: Evidence): string {
  if (typeof ev.deficitMs !== "number") return "";
  return ev.deficitMs === 0
    ? " It expires exactly at the instant it is needed (expiry is exclusive)."
    : ` Lifetime deficit: ${formatDuration(ev.deficitMs)}.`;
}

function draft(
  c: RequirementCheck,
  ctx: RuleContext,
  verdict: Verdict,
  severity: Severity,
  message: string,
  remediation: Remediation,
  extra: {
    evidence?: Evidence;
    dependencyPath?: readonly string[];
    assumptions?: readonly string[];
    dedupeKey?: string;
  } = {},
): FindingDraft {
  return {
    dedupeKey: extra.dedupeKey ?? reqKey(c),
    severity,
    verdict,
    resourceId: c.resourceId,
    operationId: c.operationId,
    workflowId: ctx.model.workflow.id,
    message,
    dependencyPath: extra.dependencyPath ?? c.effective?.boundBy ?? [c.resourceId],
    evidence: extra.evidence ?? lifetimeEvidence(ctx, c),
    assumptions: [...assumptionsFor(c), ...(extra.assumptions ?? [])],
    remediation,
  };
}

// Resources by id, built once per model. Rules look a resource up for every
// finding; a linear scan made validation O(findings × resources). Models are
// read-only once built, so the index stays valid for the model's lifetime and
// the WeakMap lets it be collected with the model.
const resourceIndexes = new WeakMap<Model, ReadonlyMap<string, Resource>>();

function resourceById(model: Model, id: string): Resource | undefined {
  let index = resourceIndexes.get(model);
  if (index === undefined) {
    index = new Map(model.resources.map((r) => [r.id, r]));
    resourceIndexes.set(model, index);
  }
  return index.get(id);
}

function refreshOr(
  ctx: RuleContext,
  resourceId: string,
  fallback: Recommendation,
  fallbackText: string,
  opId: string,
): Remediation {
  const r = resourceById(ctx.model, resourceId);
  if (r?.refresh?.refreshable) {
    return {
      action: "REFRESH_RESOURCE",
      description: `Refresh "${resourceId}" immediately before "${opId}" and revalidate after the refresh.`,
    };
  }
  return { action: fallback, description: fallbackText };
}

function violationMessage(ctx: RuleContext, c: RequirementCheck, cause: string): string {
  const ev = lifetimeEvidence(ctx, c);
  const margin = c.safetyBufferMs + c.clockSkewToleranceMs;
  const marginText = margin > 0 ? ` plus ${formatDuration(margin)} of safety buffer and clock-skew tolerance` : "";
  return (
    `Operation "${c.operationId}" needs "${c.resourceId}" at ${rel(ctx, c.requiredAt)} (${SEMANTICS_TEXT[c.semantics]})${marginText}, ` +
    `but "${c.resourceId}" is valid only until ${rel(ctx, c.effective?.effectiveExpiresAt)}${cause}.${deficitText(ev)}`
  );
}

function isViolated(c: RequirementCheck): boolean {
  return c.status === "violated";
}

function rule(def: Omit<Rule, "evaluate">, evaluate: (ctx: RuleContext) => FindingDraft[]): Rule {
  return Object.freeze({ ...def, evaluate });
}

// ---------------------------------------------------------------------------
// EG001 RESOURCE_EXPIRED
// ---------------------------------------------------------------------------

export const EG001 = rule(
  {
    id: "EG001",
    code: "RESOURCE_EXPIRED",
    title: "Resource already expired",
    description: "A required resource is already expired at the evaluation instant (after clock-skew tolerance).",
    priority: 10,
  },
  (ctx) =>
    ctx.checks
      .filter((c) => c.status === "expired" && !ctx.checkpoint?.resourceIds.has(c.resourceId))
      .map((c) =>
        draft(
          c,
          ctx,
          "VIOLATION",
          "error",
          `"${c.resourceId}" expired at ${rel(ctx, c.effective?.effectiveExpiresAt)}, before evaluation at ${rel(ctx, ctx.now)}; operation "${c.operationId}" cannot use it.`,
          refreshOr(
            ctx,
            c.resourceId,
            "REISSUE_CLOSER_TO_USE",
            `Issue a new "${c.resourceId}" before running "${c.operationId}".`,
            c.operationId,
          ),
        ),
      ),
);

// ---------------------------------------------------------------------------
// EG002 INSUFFICIENT_LIFETIME
// ---------------------------------------------------------------------------

export const EG002 = rule(
  {
    id: "EG002",
    code: "INSUFFICIENT_LIFETIME",
    title: "Insufficient resource lifetime",
    description:
      "A resource expires before the latest instant an operation needs it. Also reported as UNKNOWN when the resource's expiry is not declared.",
    priority: 100,
  },
  (ctx) => {
    const out: FindingDraft[] = [];
    for (const c of ctx.checks) {
      if (isViolated(c)) {
        const approval = c.timing?.toStart.approvalMs ?? 0;
        const cause =
          approval > 0 && Number.isFinite(approval)
            ? `; an approval step on the path can take up to ${formatDuration(approval)}`
            : "";
        const ev = lifetimeEvidence(ctx, c);
        out.push(
          draft(
            c,
            ctx,
            "VIOLATION",
            "error",
            violationMessage(ctx, c, cause),
            refreshOr(
              ctx,
              c.resourceId,
              "EXTEND_LIFETIME",
              `Give "${c.resourceId}" at least ${formatDuration(Number(ev.deficitMs ?? 0) + 1)} more lifetime, issue it closer to "${c.operationId}", or shorten the steps before it.`,
              c.operationId,
            ),
          ),
        );
      } else if (c.status === "unknown-expiry" && c.effective?.unknownCause?.kind === "undeclared") {
        const source = c.effective.unknownCause.resourceId;
        out.push(
          draft(
            c,
            ctx,
            "UNKNOWN",
            "warning",
            source === c.resourceId
              ? `"${c.resourceId}" has no declared expiry, so ExpiryGraph cannot tell whether it is still valid when "${c.operationId}" needs it.`
              : `"${c.resourceId}" depends on "${source}", whose expiry is not declared, so its effective expiry is unknown when "${c.operationId}" needs it.`,
            { action: "DECLARE_EXPIRY", description: `Declare expiresAt, ttl or expiration: NEVER for "${source}".` },
            { dependencyPath: c.effective.unknownPath ?? [c.resourceId] },
          ),
        );
      }
    }
    return out;
  },
);

// ---------------------------------------------------------------------------
// EG003 DEPENDENCY_EXPIRES_EARLIER
// ---------------------------------------------------------------------------

export const EG003 = rule(
  {
    id: "EG003",
    code: "DEPENDENCY_EXPIRES_EARLIER",
    title: "Dependency expires earlier",
    description:
      "The resource's own lifetime would be enough, but a BOUNDED_BY dependency (for example the credentials that signed a URL) ends it earlier; or a REQUIRED_AT_ISSUE dependency had already expired when the resource was issued.",
    priority: 60,
  },
  (ctx) =>
    ctx.checks
      .filter(
        (c) =>
          (isViolated(c) || c.status === "expired") &&
          c.effective !== undefined &&
          c.effective.boundBy.length > 1 &&
          (c.passesWithOwnExpiry === true || c.effective.issuedInvalid !== undefined),
      )
      .map((c) => {
        const eff = c.effective as NonNullable<typeof c.effective>;
        const bound = eff.boundBy[eff.boundBy.length - 1] as string;
        const cause = eff.issuedInvalid
          ? `, because it was issued at ${rel(ctx, eff.issuedInvalid.issuedAt)} after "${eff.issuedInvalid.dependencyId}" had expired at ${rel(ctx, eff.issuedInvalid.dependencyExpiresAt)}`
          : `, because it is bounded by "${bound}" (path ${eff.boundBy.join(" → ")}); its own expiry at ${rel(ctx, eff.ownExpiresAt)} would have been enough`;
        return draft(c, ctx, "VIOLATION", "error", violationMessage(ctx, c, cause), {
          action: "EXTEND_DEPENDENCY_LIFETIME",
          description: eff.issuedInvalid
            ? `Issue "${c.resourceId}" while "${eff.issuedInvalid.dependencyId}" is still valid.`
            : `Extend the lifetime of "${bound}" (or sign "${c.resourceId}" with longer-lived credentials), or refresh "${bound}" and reissue "${c.resourceId}" before "${c.operationId}".`,
        });
      }),
);

// ---------------------------------------------------------------------------
// EG004 QUEUE_DELAY_EXCEEDS_LIFETIME
// ---------------------------------------------------------------------------

export const EG004 = rule(
  {
    id: "EG004",
    code: "QUEUE_DELAY_EXCEEDS_LIFETIME",
    title: "Queue delay exceeds lifetime",
    description:
      "The requirement would hold without the queue delay on the critical path (queueDelay fields and operations of kind 'queue').",
    priority: 80,
  },
  (ctx) =>
    ctx.checks
      .filter((c) => isViolated(c) && (c.timing?.toStart.queueMs ?? 0) > 0 && c.passesWithoutQueue === true)
      .map((c) =>
        draft(
          c,
          ctx,
          "VIOLATION",
          "error",
          violationMessage(
            ctx,
            c,
            `; up to ${formatDuration(c.timing?.toStart.queueMs ?? 0)} of that wait is queue delay`,
          ),
          {
            action: "REDUCE_QUEUE_DELAY",
            description: `Create "${c.resourceId}" after the job leaves the queue (pass a reference, not the resource), or bound the queue delay below the resource's lifetime.`,
          },
        ),
      ),
);

// ---------------------------------------------------------------------------
// EG005 RETRY_WINDOW_EXCEEDS_LIFETIME
// ---------------------------------------------------------------------------

export const EG005 = rule(
  {
    id: "EG005",
    code: "RETRY_WINDOW_EXCEEDS_LIFETIME",
    title: "Retry window exceeds lifetime",
    description:
      "The first attempt would satisfy the requirement, but a later retry would need the resource after it expires.",
    priority: 70,
  },
  (ctx) =>
    ctx.checks
      .filter((c) => isViolated(c) && (c.timing?.attempts ?? 1) > 1 && c.passesWithoutRetries === true)
      .map((c) =>
        draft(
          c,
          ctx,
          "VIOLATION",
          "error",
          violationMessage(
            ctx,
            c,
            `; the first attempt is fine, but retries (${c.timing?.attempts} attempts over ${formatDuration(c.timing?.retryWindowMs ?? 0)}) run past its expiry`,
          ),
          refreshOr(
            ctx,
            c.resourceId,
            "BOUND_RETRIES",
            `Reduce attempts or backoff for "${c.operationId}", or refresh "${c.resourceId}" before each retry.`,
            c.operationId,
          ),
        ),
      ),
);

// ---------------------------------------------------------------------------
// EG006 MISSING_RESOURCE_DEPENDENCY
// ---------------------------------------------------------------------------

export const EG006 = rule(
  {
    id: "EG006",
    code: "MISSING_RESOURCE_DEPENDENCY",
    title: "Missing dependency",
    description:
      "A reference names a resource or operation that is not declared: a resource dependency, an operation's dependsOn, a required resource, or a checkpoint target.",
    priority: 40,
  },
  (ctx) =>
    ctx.missing.map((m) => {
      const what =
        m.kind === "resource-dependency"
          ? `Resource "${m.from}" depends on resource "${m.missingId}"`
          : m.kind === "operation-dependency"
            ? `Operation "${m.from}" depends on operation "${m.missingId}"`
            : m.kind === "required-resource"
              ? `Operation "${m.from}" requires resource "${m.missingId}"`
              : `Checkpoint "${m.from}" is placed after operation "${m.missingId}"`;
      const affected = affectedRequirements(ctx, (c) =>
        m.kind === "required-resource"
          ? c.operationId === m.from && c.resourceId === m.missingId
          : m.kind === "resource-dependency"
            ? c.effective?.unknownCause?.kind === "missing" && c.effective.unknownCause.missingId === m.missingId
            : c.status === "blocked-timing" &&
              c.timing?.blocked?.kind === "missing" &&
              c.timing.blocked.missingId === m.missingId,
      );
      const isOp = m.kind === "operation-dependency" || m.kind === "checkpoint-target";
      return {
        dedupeKey: `missing:${m.kind}:${m.from}:${m.missingId}`,
        severity: "error" as const,
        verdict: "UNKNOWN" as const,
        ...(isOp || m.kind === "required-resource" ? { operationId: m.from } : { resourceId: m.from }),
        workflowId: ctx.model.workflow.id,
        message: `${what}, which is not declared. Anything that relies on it cannot be evaluated.`,
        dependencyPath: [m.from, m.missingId],
        evidence: { involvedIds: [m.from, m.missingId], affectedRequirements: affected },
        assumptions: [],
        remediation: {
          action: "ADD_MISSING_DEFINITION",
          description: `Declare "${m.missingId}" or remove the reference from "${m.from}".`,
        },
      };
    }),
);

function affectedRequirements(ctx: RuleContext, pred: (c: RequirementCheck) => boolean): string[] {
  return ctx.checks.filter(pred).map((c) => `${c.operationId}/${c.resourceId}`);
}

// ---------------------------------------------------------------------------
// EG007 CIRCULAR_DEPENDENCY
// ---------------------------------------------------------------------------

export const EG007 = rule(
  {
    id: "EG007",
    code: "CIRCULAR_DEPENDENCY",
    title: "Circular dependency",
    description:
      "A cycle exists in the resource dependency graph or the operation graph, so the affected lifetimes or timings cannot be computed.",
    priority: 30,
  },
  (ctx) =>
    ctx.cycles.map((cy) => {
      const ids = new Set(cy.ids);
      const affected = affectedRequirements(ctx, (c) =>
        cy.graph === "resource"
          ? c.status === "unknown-expiry" && c.effective?.unknownCause?.kind === "cycle"
          : c.status === "blocked-timing" && c.timing?.blocked?.kind === "cycle",
      );
      const loop = [...cy.ids, cy.ids[0]].join(" → ");
      return {
        dedupeKey: `cycle:${cy.graph}:${[...ids].sort().join(",")}`,
        severity: "error" as const,
        verdict: "VIOLATION" as const,
        ...(cy.graph === "resource" ? { resourceId: cy.ids[0] as string } : { operationId: cy.ids[0] as string }),
        workflowId: ctx.model.workflow.id,
        message: `Circular ${cy.graph} dependency: ${loop}. A ${cy.graph} cannot depend on itself, directly or indirectly.`,
        dependencyPath: [...cy.ids, cy.ids[0] as string],
        evidence: { involvedIds: cy.ids, graph: cy.graph, affectedRequirements: affected },
        assumptions: [],
        remediation: { action: "BREAK_CYCLE", description: `Remove one of the dependencies in ${loop}.` },
      };
    }),
);

// ---------------------------------------------------------------------------
// EG008 UNKNOWN_EXECUTION_DURATION
// ---------------------------------------------------------------------------

export const EG008 = rule(
  {
    id: "EG008",
    code: "UNKNOWN_EXECUTION_DURATION",
    title: "Unknown execution duration",
    description:
      "The instant a resource is needed is unbounded because an operation on the path has no maxDuration, has unbounded retries, or follows a checkpoint with an unbounded resume delay.",
    priority: 90,
  },
  (ctx) =>
    ctx.checks
      .filter((c) => c.status === "unbounded")
      .map((c) => {
        const causes = c.timing?.unboundedBy ?? [];
        return draft(
          c,
          ctx,
          "UNKNOWN",
          "warning",
          `The instant "${c.operationId}" needs "${c.resourceId}" is unbounded because ${causes.map((x) => `"${x}"`).join(", ") || "an earlier step"} has no upper time bound. "${c.resourceId}" is valid until ${rel(ctx, c.effective?.effectiveExpiresAt)}.`,
          {
            action: "BOUND_DURATION",
            description: `Declare maxDuration (and a bounded retry policy) for ${causes.map((x) => `"${x}"`).join(", ") || "the steps before it"}, or add a timeout.`,
          },
          {
            dependencyPath: [...causes, c.operationId],
            evidence: { ...lifetimeEvidence(ctx, c), unboundedOperations: causes },
          },
        );
      }),
);

// ---------------------------------------------------------------------------
// EG009 STALE_CHECKPOINT_RESOURCE
// ---------------------------------------------------------------------------

export const EG009 = rule(
  {
    id: "EG009",
    code: "STALE_CHECKPOINT_RESOURCE",
    title: "Stale checkpoint resource",
    description:
      "A resource is stale after resuming from a checkpoint: it is expired at resume time, or the requirement would hold without the checkpoint's resume delay.",
    priority: 50,
  },
  (ctx) => {
    const out: FindingDraft[] = [];
    for (const c of ctx.checks) {
      const viaDelay = isViolated(c) && (c.timing?.toStart.checkpointMs ?? 0) > 0 && c.passesWithoutCheckpoint === true;
      const expiredAtResume = c.status === "expired" && ctx.checkpoint?.resourceIds.has(c.resourceId) === true;
      if (!viaDelay && !expiredAtResume) continue;
      out.push(
        draft(
          c,
          ctx,
          "VIOLATION",
          "error",
          expiredAtResume
            ? `"${c.resourceId}" from checkpoint "${ctx.checkpoint?.id}" expired at ${rel(ctx, c.effective?.effectiveExpiresAt)}, before resume at ${rel(ctx, ctx.now)}; operation "${c.operationId}" would use a stale resource.`
            : violationMessage(
                ctx,
                c,
                `; up to ${formatDuration(c.timing?.toStart.checkpointMs ?? 0)} of that wait is a checkpoint resume delay`,
              ),
          refreshOr(
            ctx,
            c.resourceId,
            "REVALIDATE_AFTER_RESUME",
            `Store a reference instead of "${c.resourceId}" in the checkpoint and reissue it after resuming, then revalidate.`,
            c.operationId,
          ),
        ),
      );
    }
    // Checkpointed resources that are expired at resume but not required by any remaining step.
    if (ctx.checkpoint) {
      const required = new Set(ctx.checks.map((c) => c.resourceId));
      for (const id of ctx.checkpoint.resourceIds) {
        if (required.has(id)) continue;
        const eff = ctx.effective.get(id);
        if (
          !eff ||
          eff.effectiveExpiresAt === null ||
          eff.effectiveExpiresAt > ctx.now + ctx.model.options.clockSkewToleranceMs
        )
          continue;
        out.push({
          dedupeKey: `checkpoint:${ctx.checkpoint.id}:${id}`,
          severity: "warning",
          verdict: "VIOLATION",
          resourceId: id,
          workflowId: ctx.model.workflow.id,
          message: `"${id}" in checkpoint "${ctx.checkpoint.id}" expired at ${rel(ctx, eff.effectiveExpiresAt)}, before resume at ${rel(ctx, ctx.now)}. No remaining step is declared to use it.`,
          dependencyPath: eff.boundBy,
          evidence: {
            evaluatedAt: formatTimestamp(ctx.now),
            effectiveExpiresAt: iso(eff.effectiveExpiresAt),
            availableLifetimeMs: eff.effectiveExpiresAt - ctx.now,
          },
          assumptions: [],
          remediation: {
            action: "REVALIDATE_AFTER_RESUME",
            description: `Drop "${id}" from the checkpoint or reissue it after resuming.`,
          },
        });
      }
    }
    return out;
  },
);

// ---------------------------------------------------------------------------
// EG010 INVALID_RESOURCE_CONTRACT
// ---------------------------------------------------------------------------

export const EG010 = rule(
  {
    id: "EG010",
    code: "INVALID_RESOURCE_CONTRACT",
    title: "Invalid resource contract",
    description:
      "A resource or requirement contract is internally inconsistent: expiry before creation, missing fields for the declared expiration or consumption semantics, offsets beyond maxDuration, or conflicting expiresAt and ttl.",
    priority: 20,
  },
  (ctx) =>
    ctx.model.contractIssues.map((issue, i) => {
      const verdict: Verdict =
        issue.severity === "error" ? "VIOLATION" : issue.severity === "warning" ? "UNKNOWN" : "VALID";
      return {
        dedupeKey:
          issue.operationId !== undefined && issue.resourceId !== undefined
            ? `req:${issue.operationId}:${issue.resourceId}`
            : `contract:${issue.resourceId ?? issue.operationId ?? ""}:${i}`,
        severity: issue.severity,
        verdict,
        ...(issue.resourceId !== undefined ? { resourceId: issue.resourceId } : {}),
        ...(issue.operationId !== undefined ? { operationId: issue.operationId } : {}),
        workflowId: ctx.model.workflow.id,
        message: issue.message,
        dependencyPath: [issue.resourceId ?? issue.operationId ?? ""].filter(Boolean),
        evidence: {},
        assumptions: [],
        remediation: { action: "FIX_CONTRACT", description: "Correct the contract fields named in the message." },
      };
    }),
);

/** The built-in rules, in id order. */
export const BUILTIN_RULES: readonly Rule[] = Object.freeze([
  EG001,
  EG002,
  EG003,
  EG004,
  EG005,
  EG006,
  EG007,
  EG008,
  EG009,
  EG010,
]);
