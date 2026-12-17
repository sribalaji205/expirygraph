import { topoSort } from "../graph/topo.js";
import type { Resource } from "../model/types.js";

export type ExpiryStatus = "known" | "never" | "unknown";

export type UnknownExpiryCause =
  | { readonly kind: "undeclared"; readonly resourceId: string }
  | { readonly kind: "cycle"; readonly resourceId: string }
  | { readonly kind: "missing"; readonly resourceId: string; readonly missingId: string };

export interface EffectiveExpiry {
  readonly id: string;
  readonly status: ExpiryStatus;
  /** Own expiry: epoch ms, `Infinity` for NEVER, `null` when unknown. */
  readonly ownExpiresAt: number | null;
  /** Expiry after applying dependency relations: epoch ms, `Infinity`, or `null`. */
  readonly effectiveExpiresAt: number | null;
  /** Resource chain that determines the effective expiry, starting with this id. */
  readonly boundBy: readonly string[];
  /** Why the effective expiry is unknown, when it is. */
  readonly unknownCause?: UnknownExpiryCause;
  /** Path from this resource to the resource whose expiry is unknown. */
  readonly unknownPath?: readonly string[];
  /** Set when a REQUIRED_AT_ISSUE dependency had expired when this resource was issued. */
  readonly issuedInvalid?: {
    readonly dependencyId: string;
    readonly dependencyExpiresAt: number;
    readonly issuedAt: number;
  };
  /** Ids along `boundBy` (and REQUIRED_AT_ISSUE checks) whose createdAt was assumed. */
  readonly assumedCreatedAt: readonly string[];
  /** Dependencies along the chain whose relation defaulted to BOUNDED_BY. */
  readonly assumedRelations: readonly string[];
  /** True when this resource itself is on a dependency cycle (not just behind one). */
  readonly onCycle?: boolean;
}

export interface EffectiveExpiryResult {
  readonly byId: ReadonlyMap<string, EffectiveExpiry>;
  readonly cycles: readonly (readonly string[])[];
  readonly missing: readonly (readonly [string, string])[];
  readonly depth: number;
}

/** The resource's own expiry, ignoring dependencies. */
export function ownExpiry(r: Resource): number | null {
  switch (r.expiration) {
    case "NEVER":
      return Number.POSITIVE_INFINITY;
    case "UNKNOWN":
      return null;
    case "ABSOLUTE":
    case "TTL": {
      const fromTtl = r.ttlMs !== null && r.createdAt !== null ? r.createdAt + r.ttlMs : null;
      if (r.expiresAt !== null && fromTtl !== null) return Math.min(r.expiresAt, fromTtl);
      return r.expiresAt ?? fromTtl;
    }
  }
}

/**
 * Computes the effective expiry of every resource in one pass over the
 * resource dependency graph (O(R + D)).
 *
 * - `BOUNDED_BY`: effective = min(own, dependency effective).
 * - `REQUIRED_AT_ISSUE`: the dependency must be valid at this resource's
 *   `createdAt`; if it was not, the resource is invalid from issue
 *   (effective expiry = issue instant).
 * - `INFORMATIONAL`: no effect.
 *
 * Unknown values propagate through `BOUNDED_BY` and `REQUIRED_AT_ISSUE`.
 * Resources on or behind a cycle get `unknown` with cause `cycle`.
 */
export function computeEffectiveExpiries(resources: readonly Resource[]): EffectiveExpiryResult {
  const byIdInput = new Map(resources.map((r) => [r.id, r]));
  const topo = topoSort(
    resources.map((r) => r.id),
    (id) => (byIdInput.get(id)?.dependencies ?? []).map((d) => d.id),
  );
  const out = new Map<string, EffectiveExpiry>();
  const onCycle = new Set(topo.cycles.flat());

  for (const id of topo.order) {
    const r = byIdInput.get(id) as Resource;
    const own = ownExpiry(r);
    let eff: number | null = own;
    let boundBy: string[] = [id];
    let unknownCause: UnknownExpiryCause | undefined =
      own === null ? { kind: "undeclared", resourceId: id } : undefined;
    let unknownPath: string[] | undefined = own === null ? [id] : undefined;
    let issuedInvalid: EffectiveExpiry["issuedInvalid"];
    const assumedCreatedAt = new Set<string>(r.createdAtAssumed ? [id] : []);
    const assumedRelations = new Set<string>();

    for (const dep of r.dependencies) {
      if (dep.relation === "INFORMATIONAL") continue;
      const d = out.get(dep.id);
      if (!d) {
        // Missing dependency (EG006): cannot know the bound.
        if (!byIdInput.has(dep.id)) {
          eff = null;
          if (unknownCause === undefined) {
            unknownCause = { kind: "missing", resourceId: id, missingId: dep.id };
            unknownPath = [id, dep.id];
          }
        }
        continue;
      }
      if (dep.relationAssumed) assumedRelations.add(`${id}→${dep.id}`);
      for (const a of d.assumedRelations) assumedRelations.add(a);
      if (d.effectiveExpiresAt === null) {
        // First cause wins: an undeclared own expiry is the most direct reason.
        if (unknownCause === undefined) {
          unknownCause = d.unknownCause ?? { kind: "undeclared", resourceId: dep.id };
          unknownPath = [id, ...(d.unknownPath ?? [dep.id])];
        }
        eff = null;
        continue;
      }
      if (dep.relation === "BOUNDED_BY") {
        for (const a of d.assumedCreatedAt) assumedCreatedAt.add(a);
        if (eff !== null && d.effectiveExpiresAt < eff) {
          eff = d.effectiveExpiresAt;
          boundBy = [id, ...d.boundBy];
        }
      } else {
        // REQUIRED_AT_ISSUE: valid at createdAt means createdAt < dependency expiry.
        const issuedAt = r.createdAt;
        if (issuedAt === null) {
          eff = null;
          if (unknownCause === undefined) {
            unknownCause = { kind: "undeclared", resourceId: id };
            unknownPath = [id];
          }
          continue;
        }
        if (d.effectiveExpiresAt <= issuedAt) {
          issuedInvalid = { dependencyId: dep.id, dependencyExpiresAt: d.effectiveExpiresAt, issuedAt };
          if (eff !== null && issuedAt < eff) {
            eff = issuedAt;
            boundBy = [id, ...d.boundBy];
          }
        }
      }
    }

    const status: ExpiryStatus = eff === null ? "unknown" : eff === Number.POSITIVE_INFINITY ? "never" : "known";
    out.set(id, {
      id,
      status,
      ownExpiresAt: own,
      effectiveExpiresAt: eff,
      boundBy: eff === null ? [id] : boundBy,
      ...(eff === null && unknownCause ? { unknownCause, unknownPath: unknownPath ?? [id] } : {}),
      ...(issuedInvalid ? { issuedInvalid } : {}),
      assumedCreatedAt: [...assumedCreatedAt],
      assumedRelations: [...assumedRelations],
    });
  }

  // Resources on or behind a cycle cannot be evaluated.
  for (const r of resources) {
    if (out.has(r.id)) continue;
    out.set(r.id, {
      id: r.id,
      status: "unknown",
      ownExpiresAt: ownExpiry(r),
      effectiveExpiresAt: null,
      boundBy: [r.id],
      unknownCause: { kind: "cycle", resourceId: r.id },
      onCycle: onCycle.has(r.id),
      unknownPath: [r.id],
      assumedCreatedAt: [],
      assumedRelations: [],
    });
  }

  return { byId: out, cycles: topo.cycles, missing: topo.missing, depth: topo.depth };
}
