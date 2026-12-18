import {
  CONSUMPTION_SEMANTICS,
  InputValidationError,
  type OperationInput,
  type Resource,
  type ResourceInput,
  type WorkflowInput,
} from "@expirygraph/core";
import type { OperationSpec, WorkflowSpec } from "./types.js";

const SEMANTICS = new Set<string>(CONSUMPTION_SEMANTICS);

/**
 * Checks that every requirement states its consumption semantics and converts
 * the spec to core's input shape. Throws `InputValidationError` otherwise:
 * the SDK never fills in a default.
 */
export function toOperationInput(op: OperationSpec, path = `operation ${String(op?.id)}`): OperationInput {
  if (typeof op !== "object" || op === null) throw new InputValidationError(`${path}: must be an object.`);
  const reqs = op.requiredResources ?? [];
  if (!Array.isArray(reqs)) throw new InputValidationError(`${path}: requiredResources must be an array.`);
  const requiredResources = reqs.map((r, i) => {
    if (typeof r !== "object" || r === null || typeof r.semantics !== "string") {
      throw new InputValidationError(
        `${path}: requiredResources[${i}] must be an object with explicit semantics (${CONSUMPTION_SEMANTICS.join(", ")}).`,
      );
    }
    if (!SEMANTICS.has(r.semantics)) {
      throw new InputValidationError(
        `${path}: requiredResources[${i}].semantics must be one of ${CONSUMPTION_SEMANTICS.join(", ")}.`,
      );
    }
    return {
      id: r.id,
      semantics: r.semantics,
      ...(r.consumptionAt !== undefined ? { consumptionAt: r.consumptionAt } : {}),
      ...(r.accessOffsets !== undefined ? { accessOffsets: [...r.accessOffsets] } : {}),
      ...(r.accessInterval !== undefined ? { accessInterval: r.accessInterval } : {}),
    };
  });
  return { ...op, requiredResources } as OperationInput;
}

export function toWorkflowInput(wf: WorkflowSpec): WorkflowInput {
  if (typeof wf !== "object" || wf === null || !Array.isArray(wf.operations)) {
    throw new InputValidationError("workflow: must be an object with an operations array.");
  }
  return {
    ...wf,
    operations: wf.operations.map((o, i) => toOperationInput(o, `workflow.operations[${i}]`)),
  } as WorkflowInput;
}

/** Ids of resources the operations require. */
export function requiredIds(ops: readonly OperationInput[]): string[] {
  const ids = new Set<string>();
  for (const o of ops) for (const r of o.requiredResources ?? []) ids.add(typeof r === "string" ? r : r.id);
  return [...ids];
}

/** Converts a normalized resource back to input form. Relative values are already resolved. */
export function resourceToInput(r: Resource): ResourceInput {
  return {
    id: r.id,
    type: r.type,
    ...(r.createdAt !== null ? { createdAt: r.createdAt } : {}),
    ...(r.expiresAt !== null ? { expiresAt: r.expiresAt } : {}),
    ...(r.ttlMs !== null ? { ttl: r.ttlMs } : {}),
    expiration: r.expiration,
    dependencies: r.dependencies.map((d) => (d.relationAssumed ? d.id : { id: d.id, relation: d.relation })),
    ...(r.refresh
      ? {
          refresh: {
            refreshable: r.refresh.refreshable,
            ...(r.refresh.maxRefreshes !== undefined ? { maxRefreshes: r.refresh.maxRefreshes } : {}),
            ...(r.refresh.lifetimeAfterRefreshMs !== undefined
              ? { lifetimeAfterRefresh: r.refresh.lifetimeAfterRefreshMs }
              : {}),
          },
        }
      : {}),
    provenance: { ...r.provenance },
    ...(r.metadata ? { metadata: { ...r.metadata } } : {}),
  };
}
