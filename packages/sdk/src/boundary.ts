import type { Analysis } from "@expirygraph/core";

/**
 * The first instant after `analysis.now` at which the passage of time alone
 * could change the verdict, or `Infinity` when time cannot change it.
 *
 * Time enters the engine in two ways:
 * 1. A resource counts as already expired once `now + clockSkew >= expiry`,
 *    so every finite effective expiry `E` is a boundary at `E - skew`.
 * 2. When the workflow has no `startAt`, it starts "now", so every required
 *    instant moves forward one-to-one with the clock and a passing
 *    requirement with margin `m` fails at `now + m`. This holds only when no
 *    operation has an absolute `earliestStart`/`latestStart` (those make
 *    timing non-linear in `now`); then no time-based reuse is allowed.
 *
 * Custom rules may read the clock in any way, so with custom rules the result
 * is only reusable at the same instant.
 */
export function nextBoundary(
  analysis: Analysis,
  options: { readonly relativeStart: boolean; readonly customRules: boolean },
): number {
  const now = analysis.now;
  const sameInstantOnly = now + 1;
  if (options.customRules) return sameInstantOnly;

  const skew = analysis.model.options.clockSkewToleranceMs;
  let boundary = Number.POSITIVE_INFINITY;
  for (const e of analysis.effective.values()) {
    const expiry = e.effectiveExpiresAt;
    if (expiry !== null && Number.isFinite(expiry) && expiry - skew > now) {
      boundary = Math.min(boundary, expiry - skew);
    }
  }

  if (options.relativeStart) {
    const absoluteTiming = analysis.model.workflow.operations.some(
      (o) => o.earliestStart !== undefined || o.latestStart !== undefined,
    );
    if (absoluteTiming) return sameInstantOnly;
    for (const c of analysis.checks) {
      if (c.marginMs === null || !Number.isFinite(c.marginMs)) continue;
      // The margin itself, plus the counterfactual margins rules use to pick
      // the most specific explanation (without queue, approval, checkpoint or
      // retries, or with the resource's own expiry). Each shifts one-to-one
      // with the clock too, so each positive one is a boundary.
      const deltas = [0];
      if (c.timing) deltas.push(c.timing.toStart.queueMs, c.timing.toStart.approvalMs, c.timing.toStart.checkpointMs);
      if (c.requiredAt !== null && c.requiredAtFirstAttempt !== null)
        deltas.push(c.requiredAt - c.requiredAtFirstAttempt);
      const own = c.effective?.ownExpiresAt;
      const eff = c.effective?.effectiveExpiresAt;
      if (own != null && eff != null && Number.isFinite(own) && Number.isFinite(eff)) deltas.push(own - eff);
      for (const d of deltas) {
        const slack = c.marginMs + d;
        if (Number.isFinite(slack) && slack > 0) boundary = Math.min(boundary, now + slack);
      }
    }
  }
  return boundary;
}
