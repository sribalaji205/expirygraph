import { LimitExceededError } from "../errors.js";

/** Upper bounds applied before any graph traversal. */
export interface Limits {
  readonly maxResources: number;
  readonly maxOperations: number;
  /** Dependencies per resource, predecessors per operation, requirements per operation. */
  readonly maxDependenciesPerNode: number;
  /** Longest dependency chain (edges) in either graph. */
  readonly maxGraphDepth: number;
  readonly maxRetryAttempts: number;
  readonly maxAccessOffsets: number;
  readonly maxCheckpoints: number;
}

export const DEFAULT_LIMITS: Limits = Object.freeze({
  maxResources: 50_000,
  maxOperations: 50_000,
  maxDependenciesPerNode: 1_000,
  maxGraphDepth: 10_000,
  maxRetryAttempts: 100,
  maxAccessOffsets: 1_000,
  maxCheckpoints: 1_000,
});

export function resolveLimits(overrides?: Partial<Limits>): Limits {
  if (!overrides) return DEFAULT_LIMITS;
  const merged = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof Limits)[]) {
    const value = overrides[key];
    if (value !== undefined) {
      if (!Number.isInteger(value) || value < 1) {
        throw new RangeError(`Limit "${key}" must be a positive integer.`);
      }
      merged[key] = value;
    }
  }
  return Object.freeze(merged);
}

export function enforceLimit(name: keyof Limits, limits: Limits, actual: number): void {
  const max = limits[name];
  if (actual > max) throw new LimitExceededError(name, max, actual);
}
