import { computeEffectiveExpiries, type EffectiveExpiry } from "./engine/effective-expiry.js";
import { evaluateModel, type ValidateOptions, type ValidationReport } from "./engine/validate.js";
import { InputValidationError } from "./errors.js";
import {
  normalizeModel,
  normalizeResource,
  parseWith,
  type ResourceInput,
  ResourceInputSchema,
  type WorkflowInput,
} from "./model/schema.js";
import type { ContractIssue, Resource } from "./model/types.js";
import { enforceLimit, type Limits, resolveLimits } from "./security/limits.js";
import { type Clock, systemClock } from "./time/clock.js";

export interface RegistryOptions {
  readonly clock?: Clock;
  readonly limits?: Partial<Limits>;
}

export interface RemainingLifetime {
  readonly resourceId: string;
  readonly status: EffectiveExpiry["status"];
  /** Milliseconds until the effective expiry (negative if expired), `Infinity` for NEVER, `null` if unknown. */
  readonly remainingMs: number | null;
  readonly effectiveExpiresAt: number | null;
  readonly boundBy: readonly string[];
  readonly expired: boolean;
}

function toInput(r: Resource): ResourceInput {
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

/**
 * In-memory store of resource lifetime metadata. Holds only normalized,
 * sanitized metadata, never raw tokens or URLs. Relative values (`ttl`
 * without `createdAt`, offsets) are resolved against the clock at
 * registration or update time. No timers are created.
 */
export class ResourceRegistry {
  readonly #resources = new Map<string, Resource>();
  readonly #clock: Clock;
  readonly #limits: Limits;
  #cache: { version: number; result: ReadonlyMap<string, EffectiveExpiry> } | undefined;
  #version = 0;

  constructor(options: RegistryOptions = {}) {
    this.#clock = options.clock ?? systemClock;
    this.#limits = resolveLimits(options.limits);
  }

  get size(): number {
    return this.#resources.size;
  }

  #normalize(input: unknown): { resource: Resource; issues: ContractIssue[] } {
    const parsed = parseWith(ResourceInputSchema, input, "resource");
    enforceLimit("maxDependenciesPerNode", this.#limits, parsed.dependencies?.length ?? 0);
    const issues: ContractIssue[] = [];
    const resource = normalizeResource(parsed, this.#clock.now(), issues, `resource.${parsed.id}`);
    return { resource, issues };
  }

  #changed(): void {
    this.#version++;
    this.#cache = undefined;
  }

  /** Registers a new resource. Throws if the id exists or the input is invalid. */
  register(input: ResourceInput): Resource {
    const { resource } = this.#normalize(input);
    if (this.#resources.has(resource.id)) {
      throw new InputValidationError(`Resource "${resource.id}" is already registered; use update().`);
    }
    enforceLimit("maxResources", this.#limits, this.#resources.size + 1);
    this.#resources.set(resource.id, resource);
    this.#changed();
    return resource;
  }

  /** Replaces fields of an existing resource and re-normalizes it. */
  update(id: string, patch: Partial<Omit<ResourceInput, "id">>): Resource {
    const current = this.#resources.get(id);
    if (!current) throw new InputValidationError(`Resource "${id}" is not registered.`);
    const { resource } = this.#normalize({ ...toInput(current), ...patch, id });
    this.#resources.set(id, resource);
    this.#changed();
    return resource;
  }

  remove(id: string): boolean {
    const removed = this.#resources.delete(id);
    if (removed) this.#changed();
    return removed;
  }

  has(id: string): boolean {
    return this.#resources.has(id);
  }

  get(id: string): Resource | undefined {
    return this.#resources.get(id);
  }

  list(): Resource[] {
    return [...this.#resources.values()];
  }

  /** Effective expiries of all resources; cached until the registry changes. */
  effectiveExpiries(): ReadonlyMap<string, EffectiveExpiry> {
    if (!this.#cache || this.#cache.version !== this.#version) {
      this.#cache = { version: this.#version, result: computeEffectiveExpiries(this.list()).byId };
    }
    return this.#cache.result;
  }

  /** Remaining lifetime at the clock's current instant, after dependencies. */
  remainingLifetime(id: string): RemainingLifetime {
    const e = this.effectiveExpiries().get(id);
    if (!e) throw new InputValidationError(`Resource "${id}" is not registered.`);
    const now = this.#clock.now();
    const remainingMs =
      e.effectiveExpiresAt === null
        ? null
        : e.effectiveExpiresAt === Number.POSITIVE_INFINITY
          ? Number.POSITIVE_INFINITY
          : e.effectiveExpiresAt - now;
    return {
      resourceId: id,
      status: e.status,
      remainingMs,
      effectiveExpiresAt: e.effectiveExpiresAt,
      boundBy: e.boundBy,
      expired: remainingMs !== null && remainingMs <= 0,
    };
  }

  /** Validates a workflow against the registered resources at the clock's current instant. */
  validateWorkflow(
    workflow: WorkflowInput,
    options: Omit<ValidateOptions, "clock"> & {
      readonly modelOptions?: { clockSkewTolerance?: string | number; defaultSafetyBuffer?: string | number };
    } = {},
  ): ValidationReport {
    const now = this.#clock.now();
    const model = normalizeModel(
      {
        version: 1,
        resources: this.list().map(toInput),
        workflow,
        ...(options.modelOptions ? { options: options.modelOptions } : {}),
      },
      { now, ...(options.limits ? { limits: options.limits } : {}) },
    );
    return evaluateModel(model, { ...options, now });
  }
}
