import {
  type AdapterResult,
  analyzeModel,
  type Clock,
  validateCheckpoint as coreValidateCheckpoint,
  evaluateModel,
  type Finding,
  formatTimestamp,
  InputValidationError,
  type Limits,
  looksSecret,
  normalizeModel,
  type Resource,
  type ResourceAdapter,
  type ResourceInput,
  ResourceRegistry,
  type Rule,
  redactText,
  systemClock,
  type ValidationReport,
  type WorkflowInput,
} from "@expirygraph/core";
import { nextBoundary } from "./boundary.js";
import { requiredIds, resourceToInput, toOperationInput, toWorkflowInput } from "./spec.js";
import type {
  CheckpointSpec,
  ExpiryGraphEvent,
  ExpiryGraphEventType,
  ExpiryGraphListener,
  OperationSpec,
  RefreshAndRevalidateResult,
  RefreshedLifetime,
  RefreshHandler,
  RefreshHandlerOptions,
  RefreshRecord,
  ResourceLifetime,
  SdkValidationResult,
  WorkflowSpec,
} from "./types.js";

export interface ExpiryGraphOptions {
  /** Time source. Defaults to the system clock; tests inject a fixed or manual clock. */
  readonly clock?: Clock;
  readonly limits?: Partial<Limits>;
  /** Workflow options applied to every validation. */
  readonly modelOptions?: {
    readonly clockSkewTolerance?: string | number;
    readonly defaultSafetyBuffer?: string | number;
  };
  /** Maximum cached validation results (default 256, 0 disables caching). */
  readonly cacheSize?: number;
}

interface CacheEntry {
  readonly versions: ReadonlyMap<string, number | undefined>;
  readonly computedAt: number;
  readonly reusableUntil: number;
  readonly report: ValidationReport;
}

interface HandlerEntry {
  readonly handler: RefreshHandler;
  readonly maxAttempts: number;
  readonly timeoutMs: number;
}

/** Recommendations a refresh can address. */
const REFRESHABLE_ACTIONS = new Set([
  "REFRESH_RESOURCE",
  "EXTEND_LIFETIME",
  "REISSUE_CLOSER_TO_USE",
  "EXTEND_DEPENDENCY_LIFETIME",
  "REVALIDATE_AFTER_RESUME",
]);

const DEFAULT_CACHE_SIZE = 256;

function assertNoSecret(value: string, what: string): void {
  if (looksSecret(value)) {
    throw new InputValidationError(`${what} looks like a token, key or signed URL; pass metadata, not secrets.`);
  }
}

/**
 * Redaction for free text the SDK keeps (provenance details, failure reasons):
 * secrets are redacted and whole URLs are replaced, since a host or object
 * path can itself be sensitive.
 */
function redactFreeText(text: string): string {
  return redactText(text).replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"')]+/gi, "[URL]");
}

function errorReason(error: unknown): string {
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? redactFreeText(error.message).slice(0, 200) : "";
  return message ? `${name}: ${message}` : name;
}

/**
 * Runtime validation of resource lifetimes for applications.
 *
 * Holds lifetime metadata only (never tokens, URLs or keys), creates no
 * timers except a bounded, cleared timeout around an application refresh
 * callback, and makes no network requests. Everything is driven by explicit
 * calls; events are delivered synchronously.
 */
export class ExpiryGraph {
  readonly #clock: Clock;
  readonly #limits: Partial<Limits> | undefined;
  readonly #modelOptions: ExpiryGraphOptions["modelOptions"];
  readonly #registry: ResourceRegistry;
  readonly #versions = new Map<string, number>();
  readonly #refreshCounts = new Map<string, number>();
  /**
   * Resources issued under an earlier instance of a BOUNDED_BY dependency
   * that has since been refreshed: they stay bounded by the old instance's
   * expiry (a URL signed with old credentials does not gain the new ones).
   */
  readonly #pins = new Map<string, { readonly dependencyId: string; readonly expiresAt: number }>();
  readonly #listeners = new Set<{ listener: ExpiryGraphListener; types: ReadonlySet<string> | null }>();
  readonly #rules: Rule[] = [];
  readonly #adapters = new Map<string, ResourceAdapter<unknown>>();
  readonly #handlers = new Map<string, HandlerEntry>();
  readonly #cache = new Map<string, CacheEntry>();
  readonly #cacheSize: number;
  #version = 0;

  constructor(options: ExpiryGraphOptions = {}) {
    this.#clock = options.clock ?? systemClock;
    this.#limits = options.limits;
    this.#modelOptions = options.modelOptions;
    this.#registry = new ResourceRegistry({
      clock: this.#clock,
      ...(options.limits ? { limits: options.limits } : {}),
    });
    this.#cacheSize = Math.max(0, Math.floor(options.cacheSize ?? DEFAULT_CACHE_SIZE));
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  /**
   * Subscribes to events, optionally only some types. Returns a function that
   * unsubscribes. Listeners run synchronously; an exception thrown by a
   * listener propagates to the caller of the method that emitted the event
   * (after the state change it reports has been applied).
   */
  subscribe(listener: ExpiryGraphListener, types?: readonly ExpiryGraphEventType[]): () => void {
    const entry = { listener, types: types ? new Set<string>(types) : null };
    this.#listeners.add(entry);
    return () => {
      this.#listeners.delete(entry);
    };
  }

  #emit(event: ExpiryGraphEvent): void {
    for (const { listener, types } of [...this.#listeners]) {
      if (types === null || types.has(event.type)) listener(event);
    }
  }

  // -------------------------------------------------------------------------
  // Resources
  // -------------------------------------------------------------------------

  #bump(id: string): number {
    this.#version++;
    this.#versions.set(id, this.#version);
    return this.#version;
  }

  #checkInput(input: Partial<ResourceInput>): ResourceInput {
    if (typeof input !== "object" || input === null) throw new InputValidationError("resource: must be an object.");
    if (typeof input.id === "string") assertNoSecret(input.id, "Resource id");
    if (typeof input.type === "string") assertNoSecret(input.type, "Resource type");
    const detail = input.provenance?.detail;
    return {
      ...input,
      ...(input.provenance
        ? { provenance: { ...input.provenance, ...(detail !== undefined ? { detail: redactFreeText(detail) } : {}) } }
        : {}),
    } as ResourceInput;
  }

  /** Registers resource metadata. Relative values (`ttl` without `createdAt`) are anchored at the current instant. */
  registerResource(input: ResourceInput): Resource {
    const resource = this.#registry.register(this.#checkInput(input));
    const version = this.#bump(resource.id);
    this.#emit({ type: "resource.registered", resourceId: resource.id, version });
    return resource;
  }

  /** Updates fields of a registered resource. */
  updateResource(id: string, patch: Partial<Omit<ResourceInput, "id">>): Resource {
    const resource = this.#registry.update(id, this.#checkInput(patch) as Partial<Omit<ResourceInput, "id">>);
    if (patch.createdAt !== undefined || patch.expiresAt !== undefined || patch.ttl !== undefined)
      this.#pins.delete(id);
    const version = this.#bump(id);
    this.#emit({ type: "resource.updated", resourceId: id, version });
    return resource;
  }

  /** Replaces a resource's metadata entirely (used after a refresh or adapter extraction). */
  #replace(input: ResourceInput): Resource {
    const existed = this.#registry.has(input.id);
    const checked = this.#checkInput(input);
    // Validate before removing, so a bad replacement leaves the old resource in place.
    const probe = new ResourceRegistry({ clock: this.#clock, ...(this.#limits ? { limits: this.#limits } : {}) });
    probe.register(checked);
    if (existed) this.#pinDependents(input.id);
    this.#pins.delete(input.id);
    if (existed) this.#registry.remove(input.id);
    const resource = this.#registry.register(checked);
    const version = this.#bump(input.id);
    this.#emit({ type: existed ? "resource.updated" : "resource.registered", resourceId: input.id, version });
    return resource;
  }

  /** Before `id` is replaced, pins resources bounded by its current instance to its current expiry. */
  #pinDependents(id: string): void {
    const old = this.#registry.effectiveExpiries().get(id)?.effectiveExpiresAt;
    if (old === null || old === undefined || !Number.isFinite(old)) return;
    for (const r of this.#registry.list()) {
      if (r.id === id || !r.dependencies.some((d) => d.id === id && d.relation === "BOUNDED_BY")) continue;
      const current = this.#pins.get(r.id);
      if (!current || old < current.expiresAt) this.#pins.set(r.id, { dependencyId: id, expiresAt: old });
    }
  }

  /** Input for the engine, applying a pin (see `#pins`) as an explicit absolute expiry. */
  #toEngineInput(r: Resource): ResourceInput {
    const input = resourceToInput(r);
    const pin = this.#pins.get(r.id);
    if (!pin) return input;
    const ownFromTtl = r.ttlMs !== null && r.createdAt !== null ? r.createdAt + r.ttlMs : null;
    const own = [r.expiresAt, ownFromTtl].filter((v): v is number => v !== null);
    const { ttl: _ttl, expiresAt: _exp, expiration: _x, metadata, ...rest } = input;
    return {
      ...rest,
      expiresAt: Math.min(pin.expiresAt, ...own),
      expiration: "ABSOLUTE",
      metadata: { ...(metadata ?? {}), boundedByPreviousIssueOf: pin.dependencyId },
    };
  }

  removeResource(id: string): boolean {
    const removed = this.#registry.remove(id);
    if (removed) {
      this.#versions.delete(id);
      this.#refreshCounts.delete(id);
      this.#pins.delete(id);
      this.#version++;
      this.#emit({ type: "resource.removed", resourceId: id });
    }
    return removed;
  }

  getResource(id: string): Resource | undefined {
    return this.#registry.get(id);
  }

  listResources(): Resource[] {
    return this.#registry.list();
  }

  /** Remaining lifetime at the current instant, after dependencies. */
  remainingLifetime(id: string): ResourceLifetime {
    const r = this.#registry.remainingLifetime(id);
    const pin = this.#pins.get(id);
    let expiresAt = r.effectiveExpiresAt;
    let boundBy = r.boundBy;
    let status = r.status;
    if (pin && (expiresAt === null || pin.expiresAt < expiresAt)) {
      // An unknown expiry stays unknown: the pin only gives an upper bound.
      if (expiresAt !== null) {
        expiresAt = pin.expiresAt;
        boundBy = [id, `${pin.dependencyId} (previous issue)`];
        status = "known";
      }
    }
    const finite = expiresAt !== null && Number.isFinite(expiresAt);
    const remainingMs = finite ? (expiresAt as number) - this.#clock.now() : null;
    return {
      resourceId: r.resourceId,
      status,
      remainingMs,
      effectiveExpiresAt: finite ? formatTimestamp(expiresAt as number) : null,
      boundBy,
      expired: remainingMs !== null && remainingMs <= 0,
    };
  }

  // -------------------------------------------------------------------------
  // Rules and adapters
  // -------------------------------------------------------------------------

  /** Adds a custom rule. Ids must be unique, including against built-in rules. */
  registerRule(rule: Rule): void {
    if (this.#rules.some((r) => r.id === rule.id))
      throw new InputValidationError(`Rule "${rule.id}" is already registered.`);
    this.#rules.push(rule);
    this.#cache.clear();
  }

  /** Adds a resource adapter. Names must be unique. */
  registerAdapter<I>(adapter: ResourceAdapter<I>): void {
    if (this.#adapters.has(adapter.name))
      throw new InputValidationError(`Adapter "${adapter.name}" is already registered.`);
    this.#adapters.set(adapter.name, adapter as ResourceAdapter<unknown>);
  }

  /**
   * Extracts metadata with a registered adapter and registers (or replaces)
   * the resource. The input itself is never stored. When the adapter returns
   * UNKNOWN, the resource is registered with an UNKNOWN expiry so validation
   * reports it as UNKNOWN instead of treating it as safe.
   */
  async registerFromAdapter(
    adapterName: string,
    resourceId: string,
    input: unknown,
    overrides: Partial<Pick<ResourceInput, "dependencies" | "refresh" | "type">> = {},
  ): Promise<{ readonly resource: Resource; readonly result: AdapterResult }> {
    const adapter = this.#adapters.get(adapterName);
    if (!adapter) throw new InputValidationError(`Adapter "${adapterName}" is not registered.`);
    assertNoSecret(resourceId, "Resource id");
    let result: AdapterResult;
    try {
      result = await adapter.extract(input, { resourceId, now: this.#clock.now() });
    } catch (error) {
      result = { status: "UNKNOWN", reason: `adapter "${adapterName}" failed: ${errorReason(error)}` };
    }
    // Safety net: an adapter must never hand back the raw input.
    if (looksSecret(JSON.stringify(result))) {
      throw new InputValidationError(`Adapter "${adapterName}" returned secret-looking data; it was not stored.`);
    }
    const base =
      result.status === "OK"
        ? {
            ...result.resource,
            id: resourceId,
            provenance: {
              source: "adapter" as const,
              detail: redactFreeText(
                [adapterName, result.verified ? "verified" : "not verified", ...result.notes].join("; "),
              ).slice(0, 256),
            },
          }
        : {
            id: resourceId,
            type: result.type ?? adapter.resourceTypes[0] ?? "unknown",
            expiration: "UNKNOWN" as const,
            provenance: {
              source: "adapter" as const,
              detail: redactFreeText(`${adapterName}: ${result.reason}`).slice(0, 256),
            },
          };
    const resource = this.#replace({ ...base, ...overrides, id: resourceId } as ResourceInput);
    return { resource, result };
  }

  // -------------------------------------------------------------------------
  // Validation
  // -------------------------------------------------------------------------

  /** Registered resources needed by `ids`, plus their dependencies, transitively. */
  #closure(ids: readonly string[]): { resources: Resource[]; versions: Map<string, number | undefined> } {
    const versions = new Map<string, number | undefined>();
    const resources: Resource[] = [];
    const stack = [...ids];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (versions.has(id)) continue;
      const r = this.#registry.get(id);
      versions.set(id, r ? this.#versions.get(id) : undefined);
      if (r) {
        resources.push(r);
        for (const d of r.dependencies) stack.push(d.id);
      }
    }
    resources.sort((a, b) => a.id.localeCompare(b.id));
    return { resources, versions };
  }

  #validate(target: "operation" | "workflow", workflow: WorkflowInput): SdkValidationResult {
    const now = this.#clock.now();
    const key = `${target}\u0000${JSON.stringify(workflow)}`;
    const { resources, versions } = this.#closure(requiredIds(workflow.operations));

    const hit = this.#cache.get(key);
    if (
      hit &&
      now >= hit.computedAt &&
      now < hit.reusableUntil &&
      hit.versions.size === versions.size &&
      [...versions].every(([id, v]) => hit.versions.get(id) === v && hit.versions.has(id))
    ) {
      return this.#completed(target, workflow.id, {
        report: hit.report,
        cached: true,
        validUntil: iso(hit.reusableUntil),
      });
    }

    const model = normalizeModel(
      {
        version: 1,
        resources: resources.map((r) => this.#toEngineInput(r)),
        workflow,
        ...(this.#modelOptions ? { options: this.#modelOptions } : {}),
      },
      { now, ...(this.#limits ? { limits: this.#limits } : {}) },
    );
    const options = {
      now,
      ...(this.#limits ? { limits: this.#limits } : {}),
      ...(this.#rules.length > 0 ? { extraRules: this.#rules } : {}),
    };
    const report = evaluateModel(model, options);
    const reusableUntil = nextBoundary(analyzeModel(model, now, this.#limits), {
      relativeStart: workflow.startAt === undefined,
      customRules: this.#rules.length > 0,
    });
    if (this.#cacheSize > 0) {
      this.#cache.delete(key);
      this.#cache.set(key, { versions, computedAt: now, reusableUntil, report });
      while (this.#cache.size > this.#cacheSize) {
        const oldest = this.#cache.keys().next().value as string;
        this.#cache.delete(oldest);
      }
    }
    return this.#completed(target, workflow.id, { report, cached: false, validUntil: iso(reusableUntil) });
  }

  #completed(target: "operation" | "workflow" | "checkpoint", targetId: string, result: SdkValidationResult) {
    this.#emit({
      type: "validation.completed",
      target,
      targetId,
      verdict: result.report.verdict,
      cached: result.cached,
      violations: result.report.summary.violations,
      unknowns: result.report.summary.unknowns,
    });
    return result;
  }

  /**
   * Validates one operation against the registered resources. Every
   * requirement must declare its consumption semantics. Without `startAt`,
   * the operation starts now.
   */
  validateOperation(
    operation: OperationSpec,
    options: { readonly startAt?: number | string } = {},
  ): SdkValidationResult {
    const op = toOperationInput(operation);
    return this.#validate("operation", {
      id: `operation:${op.id}`,
      ...(options.startAt !== undefined ? { startAt: options.startAt } : {}),
      operations: [op],
    });
  }

  /** Validates a workflow against the registered resources. Without `startAt`, it starts now. */
  validateWorkflow(workflow: WorkflowSpec): SdkValidationResult {
    return this.#validate("workflow", toWorkflowInput(workflow));
  }

  /**
   * Validates resuming from a checkpoint: every captured resource must still
   * be valid at resume, and remaining operations are checked from the resume
   * instant. Not cached.
   */
  validateCheckpoint(checkpoint: CheckpointSpec): SdkValidationResult {
    const missing = checkpoint.resources.filter((id) => !this.#registry.has(id));
    if (missing.length > 0) {
      throw new InputValidationError(
        `Checkpoint "${checkpoint.id}" captured unregistered resources: ${missing.join(", ")}.`,
      );
    }
    const remaining = (checkpoint.remaining ?? []).map((o, i) => toOperationInput(o, `checkpoint.remaining[${i}]`));
    const ids = [...new Set([...checkpoint.resources, ...requiredIds(remaining)])];
    const { resources } = this.#closure(ids);
    const report = coreValidateCheckpoint(
      {
        id: checkpoint.id,
        resources: resources.map((r) => this.#toEngineInput(r)),
        ...(remaining.length > 0 ? { remaining: { operations: remaining } } : {}),
        ...(this.#modelOptions ? { options: this.#modelOptions } : {}),
      },
      {
        clock: this.#clock,
        ...(checkpoint.resumeAt !== undefined ? { resumeAt: checkpoint.resumeAt } : {}),
        ...(this.#limits ? { limits: this.#limits } : {}),
        ...(this.#rules.length > 0 ? { extraRules: this.#rules } : {}),
      },
    );
    return this.#completed("checkpoint", checkpoint.id, { report, cached: false, validUntil: null });
  }

  // -------------------------------------------------------------------------
  // Refresh
  // -------------------------------------------------------------------------

  /**
   * Authorizes refreshing resources of `resourceType` with an application
   * callback. Nothing is refreshed until `refreshAndRevalidate` is called.
   */
  registerRefreshHandler(resourceType: string, handler: RefreshHandler, options: RefreshHandlerOptions = {}): void {
    if (this.#handlers.has(resourceType)) {
      throw new InputValidationError(`A refresh handler for type "${resourceType}" is already registered.`);
    }
    const maxAttempts = options.maxAttempts ?? 2;
    const timeoutMs = options.timeoutMs ?? 10_000;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
      throw new InputValidationError("maxAttempts must be an integer from 1 to 5.");
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000) {
      throw new InputValidationError("timeoutMs must be an integer from 1 to 300000.");
    }
    this.#handlers.set(resourceType, { handler, maxAttempts, timeoutMs });
  }

  /** Removes a refresh handler. */
  unregisterRefreshHandler(resourceType: string): boolean {
    return this.#handlers.delete(resourceType);
  }

  /**
   * Validates, refreshes the resources behind refreshable violations with the
   * registered handlers, and, if anything was refreshed, validates again.
   * `onlyResources` restricts which resources may be refreshed.
   */
  async refreshAndRevalidate(
    target:
      | { readonly operation: OperationSpec; readonly startAt?: number | string }
      | { readonly workflow: WorkflowSpec },
    options: { readonly onlyResources?: readonly string[] } = {},
  ): Promise<RefreshAndRevalidateResult> {
    const validate = () =>
      "workflow" in target
        ? this.validateWorkflow(target.workflow)
        : this.validateOperation(target.operation, target.startAt !== undefined ? { startAt: target.startAt } : {});
    const before = validate();
    const candidates = this.#refreshCandidates(before.report.findings);
    const records: RefreshRecord[] = [];
    const allowed = options.onlyResources ? new Set(options.onlyResources) : null;
    for (const { resourceId, finding } of candidates) {
      records.push(await this.#refreshOne(resourceId, finding, allowed));
    }
    if (!records.some((r) => r.outcome === "refreshed")) {
      return { before, refreshed: records, verdict: before.report.verdict };
    }
    const after = validate();
    return { before, after, refreshed: records, verdict: after.report.verdict };
  }

  /** Resources to refresh, dependencies before dependents, each once. */
  #refreshCandidates(findings: readonly Finding[]): { resourceId: string; finding: Finding }[] {
    const out: { resourceId: string; finding: Finding }[] = [];
    const seen = new Set<string>();
    const add = (id: string | undefined, finding: Finding) => {
      if (id === undefined || seen.has(id)) return;
      seen.add(id);
      out.push({ resourceId: id, finding });
    };
    for (const f of findings) {
      if (f.verdict !== "VIOLATION" || f.severity === "info" || !REFRESHABLE_ACTIONS.has(f.remediation.action))
        continue;
      const boundedBy = typeof f.evidence.boundedBy === "string" ? f.evidence.boundedBy : undefined;
      add(boundedBy, f);
      add(f.resourceId, f);
    }
    return out;
  }

  async #refreshOne(resourceId: string, finding: Finding, allowed: ReadonlySet<string> | null): Promise<RefreshRecord> {
    const skip = (reason: string): RefreshRecord => {
      this.#emit({ type: "refresh.skipped", resourceId, reason });
      return { resourceId, outcome: "skipped", attempts: 0, reason };
    };
    const resource = this.#registry.get(resourceId);
    if (!resource) return skip("resource is not registered");
    if (allowed && !allowed.has(resourceId)) return skip("not in onlyResources");
    const entry = this.#handlers.get(resource.type);
    if (!entry) return skip(`no refresh handler registered for type "${resource.type}"`);
    if (resource.refresh?.refreshable === false) return skip("resource is declared not refreshable");
    const done = this.#refreshCounts.get(resourceId) ?? 0;
    if (resource.refresh?.maxRefreshes !== undefined && done >= resource.refresh.maxRefreshes) {
      return skip(`refresh limit reached (${resource.refresh.maxRefreshes})`);
    }

    const trigger = {
      ruleId: finding.ruleId,
      code: finding.code,
      deficitMs: typeof finding.evidence.deficitMs === "number" ? finding.evidence.deficitMs : null,
    };
    let reason = "no attempt made";
    for (let attempt = 1; attempt <= entry.maxAttempts; attempt++) {
      this.#emit({ type: "refresh.attempted", resourceId, attempt });
      let lifetime: RefreshedLifetime | null;
      try {
        lifetime = await withTimeout(entry.timeoutMs, (signal) =>
          entry.handler({ resourceId, resourceType: resource.type, attempt, signal, trigger }),
        );
      } catch (error) {
        reason =
          error instanceof TimeoutError
            ? `attempt ${attempt} timed out after ${entry.timeoutMs} ms`
            : errorReason(error);
        continue;
      }
      if (lifetime === null || (lifetime.expiresAt === undefined && lifetime.ttl === undefined)) {
        reason = "handler returned no new lifetime";
        continue;
      }
      try {
        const current = resourceToInput(resource);
        const { expiresAt: _e, ttl: _t, createdAt: _c, expiration: _x, metadata: oldMetadata, ...rest } = current;
        this.#replace({
          ...rest,
          createdAt: lifetime.createdAt ?? this.#clock.now(),
          ...(lifetime.expiresAt !== undefined ? { expiresAt: lifetime.expiresAt } : {}),
          ...(lifetime.ttl !== undefined ? { ttl: lifetime.ttl } : {}),
          ...(lifetime.metadata !== undefined
            ? { metadata: { ...lifetime.metadata } }
            : oldMetadata
              ? { metadata: oldMetadata }
              : {}),
        } as ResourceInput);
      } catch (error) {
        reason = `handler returned invalid lifetime: ${errorReason(error)}`;
        continue;
      }
      this.#refreshCounts.set(resourceId, done + 1);
      this.#emit({ type: "refresh.succeeded", resourceId, attempts: attempt });
      return { resourceId, outcome: "refreshed", attempts: attempt };
    }
    this.#emit({ type: "refresh.failed", resourceId, attempts: entry.maxAttempts, reason });
    return { resourceId, outcome: "failed", attempts: entry.maxAttempts, reason };
  }

  /** Safe summary of state (counts only), for debugging. Never includes metadata values. */
  toJSON(): { resources: number; cachedResults: number; rules: number; adapters: string[]; refreshHandlers: string[] } {
    return {
      resources: this.#registry.size,
      cachedResults: this.#cache.size,
      rules: this.#rules.length,
      adapters: [...this.#adapters.keys()],
      refreshHandlers: [...this.#handlers.keys()],
    };
  }
}

function iso(ms: number): string | null {
  return Number.isFinite(ms) ? formatTimestamp(ms) : null;
}

class TimeoutError extends Error {
  override readonly name = "TimeoutError";
}

/** Runs `fn` with an abort signal that fires after `ms`; the timer is always cleared. */
async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => T | Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimeoutError(`timed out after ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => fn(controller.signal)), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
