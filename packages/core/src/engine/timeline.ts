import { topoSort } from "../graph/topo.js";
import type { Operation, Workflow } from "../model/types.js";

const INF = Number.POSITIVE_INFINITY;

export type TimingBlock =
  { readonly kind: "cycle" } | { readonly kind: "missing"; readonly operationId: string; readonly missingId: string };

/** Delay attributed along the critical (latest) path up to an instant. */
export interface DelayAttribution {
  readonly queueMs: number;
  readonly approvalMs: number;
  readonly checkpointMs: number;
}

export interface OperationTiming {
  readonly id: string;
  /** `null` when the operation cannot be timed (cycle or missing dependency). */
  readonly blocked: TimingBlock | null;
  readonly earliestStart: number;
  readonly latestStart: number;
  readonly earliestEnd: number;
  readonly latestEnd: number;
  /** Latest start of the last attempt (equals `latestStart` without retries). */
  readonly lastAttemptStart: number;
  /** `lastAttemptStart - latestStart`. */
  readonly retryWindowMs: number;
  readonly attempts: number;
  /** Delays on the critical path up to `latestStart` (includes own queue delay). */
  readonly toStart: DelayAttribution;
  /** Operations (and `checkpoint:<id>` markers) that make `latestStart` or `latestEnd` unbounded. */
  readonly unboundedBy: readonly string[];
  /** Operations on the critical path ending at this operation. */
  readonly criticalPath: readonly string[];
}

export interface TimelineResult {
  readonly byId: ReadonlyMap<string, OperationTiming>;
  readonly order: readonly string[];
  readonly cycles: readonly (readonly string[])[];
  readonly missing: readonly (readonly [string, string])[];
  readonly missingCheckpointTargets: readonly (readonly [string, string])[];
  readonly depth: number;
}

const ZERO: DelayAttribution = Object.freeze({ queueMs: 0, approvalMs: 0, checkpointMs: 0 });

function add(a: number, b: number): number {
  return a === INF || b === INF ? INF : a + b;
}

/** Time from the first attempt's start to the last attempt's start (worst case). */
export function retryWindow(op: Operation): number {
  const n = op.retry.maxAttempts;
  if (n === INF) return INF;
  if (n <= 1) return 0;
  if (op.maxDurationMs === INF) return INF;
  let total = (n - 1) * op.maxDurationMs;
  for (const b of op.retry.backoffsMs) total += b;
  return total;
}

/**
 * Computes start/end intervals for every operation by interval propagation in
 * topological order (O(O + E) plus the retry backoff lists).
 *
 * - Earliest bounds ignore conditional predecessors (they may be skipped).
 * - Latest bounds include every predecessor (it may run) and checkpoint
 *   resume delays after it.
 * - Retries are worst case: each failed attempt runs for `maxDuration`.
 */
export function computeTimeline(workflow: Workflow): TimelineResult {
  const ops = new Map(workflow.operations.map((o) => [o.id, o]));
  const topo = topoSort(
    workflow.operations.map((o) => o.id),
    (id) => ops.get(id)?.dependsOn ?? [],
  );

  const resumeDelay = new Map<string, { ms: number; id: string }>();
  const missingCheckpointTargets: [string, string][] = [];
  for (const c of workflow.checkpoints) {
    if (!ops.has(c.after)) {
      missingCheckpointTargets.push([c.id, c.after]);
      continue;
    }
    const prev = resumeDelay.get(c.after);
    if (!prev || c.maxResumeDelayMs > prev.ms) resumeDelay.set(c.after, { ms: c.maxResumeDelayMs, id: c.id });
  }

  const missingByOp = new Map<string, string>();
  for (const [from, to] of topo.missing) if (!missingByOp.has(from)) missingByOp.set(from, to);

  const out = new Map<string, OperationTiming>();
  const blockedTiming = (id: string, block: TimingBlock): OperationTiming => ({
    id,
    blocked: block,
    earliestStart: Number.NaN,
    latestStart: Number.NaN,
    earliestEnd: Number.NaN,
    latestEnd: Number.NaN,
    lastAttemptStart: Number.NaN,
    retryWindowMs: Number.NaN,
    attempts: ops.get(id)?.retry.maxAttempts ?? 1,
    toStart: ZERO,
    unboundedBy: [],
    criticalPath: [id],
  });

  for (const id of topo.order) {
    const op = ops.get(id) as Operation;
    const missingDep = missingByOp.get(id);
    if (missingDep !== undefined) {
      out.set(id, blockedTiming(id, { kind: "missing", operationId: id, missingId: missingDep }));
      continue;
    }
    const blockedDep = op.dependsOn.map((d) => out.get(d)).find((t) => t?.blocked);
    if (blockedDep?.blocked) {
      out.set(id, blockedTiming(id, blockedDep.blocked));
      continue;
    }

    // Earliest start: unconditional predecessors only.
    let earliest = Math.max(workflow.startAt, op.earliestStart ?? workflow.startAt);
    for (const d of op.dependsOn) {
      const dep = ops.get(d) as Operation;
      const t = out.get(d) as OperationTiming;
      if (dep.condition === undefined) earliest = Math.max(earliest, t.earliestEnd);
    }
    earliest += op.queueDelay.minMs;

    // Latest start: every predecessor, plus checkpoint resume delays.
    let latest = Math.max(workflow.startAt, op.latestStart ?? workflow.startAt, op.earliestStart ?? workflow.startAt);
    let attr: DelayAttribution = ZERO;
    let path: readonly string[] = [];
    const unbounded = new Set<string>();
    for (const d of op.dependsOn) {
      const dep = ops.get(d) as Operation;
      const t = out.get(d) as OperationTiming;
      const resume = resumeDelay.get(d);
      const candidate = add(t.latestEnd, resume?.ms ?? 0);
      if (t.latestEnd === INF) for (const u of t.unboundedBy) unbounded.add(u);
      if (resume?.ms === INF) unbounded.add(`checkpoint:${resume.id}`);
      if (candidate > latest || (candidate === INF && latest !== INF)) {
        latest = candidate;
        const occupancy = t.latestEnd === INF ? INF : t.latestEnd - t.latestStart;
        attr = {
          queueMs: add(t.toStart.queueMs, dep.kind === "queue" ? occupancy : 0),
          approvalMs: add(t.toStart.approvalMs, dep.kind === "approval" ? occupancy : 0),
          checkpointMs: add(t.toStart.checkpointMs, resume?.ms ?? 0),
        };
        path = t.criticalPath;
      }
    }
    latest = add(latest, op.queueDelay.maxMs);
    attr = { ...attr, queueMs: add(attr.queueMs, op.queueDelay.maxMs) };

    const window = retryWindow(op);
    const lastAttemptStart = add(latest, window);
    const latestEnd = add(lastAttemptStart, op.maxDurationMs);
    if (op.maxDurationMs === INF || op.retry.maxAttempts === INF) unbounded.add(id);

    out.set(id, {
      id,
      blocked: null,
      earliestStart: earliest,
      latestStart: latest,
      earliestEnd: earliest + op.minDurationMs,
      latestEnd,
      lastAttemptStart,
      retryWindowMs: window,
      attempts: op.retry.maxAttempts,
      toStart: attr,
      unboundedBy: [...unbounded].sort(),
      criticalPath: [...path, id],
    });
  }

  for (const o of workflow.operations) {
    if (!out.has(o.id)) out.set(o.id, blockedTiming(o.id, { kind: "cycle" }));
  }

  return {
    byId: out,
    order: topo.order,
    cycles: topo.cycles,
    missing: topo.missing,
    missingCheckpointTargets,
    depth: topo.depth,
  };
}
