import { z } from "zod";
import { ExpiryGraphError, InputValidationError } from "../errors.js";
import { enforceLimit, type Limits, resolveLimits } from "../security/limits.js";
import { ID_PATTERN, isSafeId, sanitizeMetadata } from "../security/sanitize.js";
import { parseDuration } from "../time/duration.js";
import { parseTimestamp, resolveTimeRef, type TimeRefInput } from "../time/timestamp.js";
import {
  CONSUMPTION_SEMANTICS,
  type ContractIssue,
  DEPENDENCY_RELATIONS,
  EXPIRATION_KINDS,
  type ExpirationKind,
  type Model,
  OPERATION_KINDS,
  type Operation,
  PROVENANCE_SOURCES,
  type Resource,
  type ResourceRequirement,
  type RetryPolicy,
  type Workflow,
} from "./types.js";

// ---------------------------------------------------------------------------
// Input schemas (external boundary). Objects are strict so that a misspelled
// field such as `maxDuraton` is an error, not a silently unbounded duration.
// ---------------------------------------------------------------------------

export const IdSchema = z
  .string()
  .regex(ID_PATTERN, "must match [A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}")
  .refine(isSafeId, "is a reserved name (constructor, prototype)");
export const DurationInputSchema = z.union([z.number().nonnegative(), z.string().min(1).max(64)]);
export const TimestampInputSchema = z.union([z.number().int(), z.string().min(1).max(64), z.date()]);
export const TimeRefInputSchema = z.union([TimestampInputSchema, z.strictObject({ offset: DurationInputSchema })]);
const UnboundedSchema = z.literal("unbounded");

export const ResourceDependencyInputSchema = z.union([
  IdSchema,
  z.strictObject({ id: IdSchema, relation: z.enum(DEPENDENCY_RELATIONS).optional() }),
]);

export const ResourceInputSchema = z.strictObject({
  id: IdSchema,
  type: z.string().min(1).max(64),
  createdAt: TimeRefInputSchema.optional(),
  expiresAt: TimeRefInputSchema.optional(),
  ttl: DurationInputSchema.optional(),
  expiration: z.enum(EXPIRATION_KINDS).optional(),
  dependencies: z.array(ResourceDependencyInputSchema).optional(),
  refresh: z
    .strictObject({
      refreshable: z.boolean(),
      maxRefreshes: z.number().int().nonnegative().optional(),
      lifetimeAfterRefresh: DurationInputSchema.optional(),
    })
    .optional(),
  provenance: z.strictObject({ source: z.enum(PROVENANCE_SOURCES), detail: z.string().max(256).optional() }).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const ResourceRequirementInputSchema = z.union([
  IdSchema,
  z.strictObject({
    id: IdSchema,
    semantics: z.enum(CONSUMPTION_SEMANTICS).optional(),
    consumptionAt: DurationInputSchema.optional(),
    accessOffsets: z.array(DurationInputSchema).optional(),
    accessInterval: DurationInputSchema.optional(),
  }),
]);

const BackoffInputSchema = z.union([
  DurationInputSchema,
  z.strictObject({
    initial: DurationInputSchema,
    multiplier: z.number().min(1).max(100).optional(),
    max: DurationInputSchema.optional(),
  }),
]);

export const OperationInputSchema = z.strictObject({
  id: IdSchema,
  kind: z.enum(OPERATION_KINDS).optional(),
  description: z.string().max(512).optional(),
  dependsOn: z.array(IdSchema).optional(),
  condition: z.string().min(1).max(128).optional(),
  earliestStart: TimeRefInputSchema.optional(),
  latestStart: TimeRefInputSchema.optional(),
  minDuration: DurationInputSchema.optional(),
  maxDuration: z.union([DurationInputSchema, UnboundedSchema]).optional(),
  queueDelay: z
    .union([DurationInputSchema, z.strictObject({ min: DurationInputSchema.optional(), max: DurationInputSchema })])
    .optional(),
  retry: z
    .strictObject({
      maxAttempts: z.union([z.number().int().min(1), UnboundedSchema]),
      backoff: BackoffInputSchema.optional(),
    })
    .optional(),
  safetyBuffer: DurationInputSchema.optional(),
  requiredResources: z.array(ResourceRequirementInputSchema).optional(),
});

export const CheckpointInputSchema = z.strictObject({
  id: IdSchema,
  after: IdSchema,
  maxResumeDelay: z.union([DurationInputSchema, UnboundedSchema]),
});

export const WorkflowInputSchema = z.strictObject({
  id: IdSchema,
  startAt: TimestampInputSchema.optional(),
  operations: z.array(OperationInputSchema),
  checkpoints: z.array(CheckpointInputSchema).optional(),
});

export const ModelOptionsInputSchema = z.strictObject({
  clockSkewTolerance: DurationInputSchema.optional(),
  defaultSafetyBuffer: DurationInputSchema.optional(),
});

export const ModelInputSchema = z.strictObject({
  version: z.literal(1).optional(),
  resources: z.array(ResourceInputSchema).default([]),
  workflow: WorkflowInputSchema,
  options: ModelOptionsInputSchema.optional(),
});

export type ResourceInput = z.input<typeof ResourceInputSchema>;
export type OperationInput = z.input<typeof OperationInputSchema>;
export type WorkflowInput = z.input<typeof WorkflowInputSchema>;
export type ModelInput = z.input<typeof ModelInputSchema>;
export type CheckpointInput = z.input<typeof CheckpointInputSchema>;

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

export interface NormalizeOptions {
  /** Instant used as workflow start when `startAt` is absent. */
  readonly now: number;
  readonly limits?: Partial<Limits>;
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
    return `${path}: ${issue.message}`;
  });
}

/** Runs `fn` and re-throws conversion errors with the field path attached. */
function at<T>(path: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof ExpiryGraphError) {
      throw new InputValidationError(`${path}: ${error.message}`, [`${path}: ${error.message}`]);
    }
    throw error;
  }
}

/** Parses untrusted input with a schema, throwing `InputValidationError`. */
export function parseWith<S extends z.ZodType>(schema: S, input: unknown, what: string): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issues = formatIssues(result.error);
    throw new InputValidationError(`Invalid ${what}: ${issues.slice(0, 5).join("; ")}`, issues);
  }
  return result.data;
}

type ParsedResource = z.output<typeof ResourceInputSchema>;
type ParsedOperation = z.output<typeof OperationInputSchema>;

/** Normalizes one resource. `reference` is the instant offsets are relative to. */
export function normalizeResource(
  r: ParsedResource,
  reference: number,
  issues: ContractIssue[],
  path = `resources.${r.id}`,
): Resource {
  const createdAtGiven = r.createdAt !== undefined;
  const createdAt = createdAtGiven
    ? at(`${path}.createdAt`, () => resolveTimeRef(r.createdAt as TimeRefInput, reference))
    : null;
  const expiresAt =
    r.expiresAt !== undefined
      ? at(`${path}.expiresAt`, () => resolveTimeRef(r.expiresAt as TimeRefInput, reference))
      : null;
  const ttlMs = r.ttl !== undefined ? at(`${path}.ttl`, () => parseDuration(r.ttl as string | number)) : null;

  let expiration: ExpirationKind;
  if (r.expiration) {
    expiration = r.expiration;
  } else if (expiresAt !== null) {
    expiration = "ABSOLUTE";
  } else if (ttlMs !== null) {
    expiration = "TTL";
  } else {
    expiration = "UNKNOWN";
  }

  if (expiration === "ABSOLUTE" && expiresAt === null) {
    issues.push({
      resourceId: r.id,
      severity: "error",
      message: `Resource "${r.id}" declares ABSOLUTE expiration but has no expiresAt.`,
    });
  }
  if (expiration === "TTL" && ttlMs === null) {
    issues.push({
      resourceId: r.id,
      severity: "error",
      message: `Resource "${r.id}" declares TTL expiration but has no ttl.`,
    });
  }
  if (expiration === "NEVER" && (expiresAt !== null || ttlMs !== null)) {
    issues.push({
      resourceId: r.id,
      severity: "error",
      message: `Resource "${r.id}" declares NEVER expiration but also gives an expiry.`,
    });
  }
  if (createdAt !== null && expiresAt !== null && expiresAt <= createdAt) {
    issues.push({
      resourceId: r.id,
      severity: "error",
      message: `Resource "${r.id}" expires at or before it is created.`,
    });
  }
  const effectiveCreatedAt = createdAt ?? reference;
  if (expiresAt !== null && ttlMs !== null && expiresAt !== effectiveCreatedAt + ttlMs) {
    issues.push({
      resourceId: r.id,
      severity: "warning",
      message: `Resource "${r.id}" has both expiresAt and ttl and they disagree; the earlier instant is used.`,
    });
  }

  const seen = new Set<string>();
  const dependencies = (r.dependencies ?? []).map((d) => {
    const dep =
      typeof d === "string"
        ? { id: d, relation: "BOUNDED_BY" as const, relationAssumed: true }
        : { id: d.id, relation: d.relation ?? ("BOUNDED_BY" as const), relationAssumed: d.relation === undefined };
    // A self-dependency is reported once, as a cycle (EG007), by the engine.
    if (seen.has(dep.id)) {
      issues.push({
        resourceId: r.id,
        severity: "info",
        message: `Resource "${r.id}" lists dependency "${dep.id}" more than once.`,
      });
    }
    seen.add(dep.id);
    return Object.freeze(dep);
  });

  const { metadata } = sanitizeMetadata(r.metadata);
  const refresh = r.refresh
    ? Object.freeze({
        refreshable: r.refresh.refreshable,
        ...(r.refresh.maxRefreshes !== undefined ? { maxRefreshes: r.refresh.maxRefreshes } : {}),
        ...(r.refresh.lifetimeAfterRefresh !== undefined
          ? {
              lifetimeAfterRefreshMs: at(`${path}.refresh.lifetimeAfterRefresh`, () =>
                parseDuration(r.refresh?.lifetimeAfterRefresh as string | number),
              ),
            }
          : {}),
      })
    : undefined;

  return Object.freeze({
    id: r.id,
    type: r.type,
    createdAt: createdAt ?? (expiration === "TTL" ? reference : null),
    createdAtAssumed: !createdAtGiven && expiration === "TTL",
    expiresAt,
    ttlMs,
    expiration,
    dependencies: Object.freeze(dependencies),
    ...(refresh ? { refresh } : {}),
    provenance: Object.freeze(
      r.provenance
        ? { source: r.provenance.source, ...(r.provenance.detail !== undefined ? { detail: r.provenance.detail } : {}) }
        : { source: "explicit" as const },
    ),
    ...(metadata ? { metadata } : {}),
  });
}

function expandBackoffs(
  backoff: z.output<typeof BackoffInputSchema> | undefined,
  retries: number,
  path: string,
): number[] {
  if (retries <= 0) return [];
  if (backoff === undefined) return new Array<number>(retries).fill(0);
  if (typeof backoff === "number" || typeof backoff === "string") {
    const fixed = at(path, () => parseDuration(backoff));
    return new Array<number>(retries).fill(fixed);
  }
  const initial = at(`${path}.initial`, () => parseDuration(backoff.initial));
  const max =
    backoff.max !== undefined
      ? at(`${path}.max`, () => parseDuration(backoff.max as string | number))
      : Number.POSITIVE_INFINITY;
  const multiplier = backoff.multiplier ?? 1;
  const out: number[] = [];
  let current = initial;
  for (let i = 0; i < retries; i++) {
    out.push(Math.min(current, max));
    current = Math.min(current * multiplier, Number.MAX_SAFE_INTEGER);
  }
  return out;
}

export function normalizeOperation(
  o: ParsedOperation,
  workflowStart: number,
  limits: Limits,
  issues: ContractIssue[],
): Operation {
  const path = `workflow.operations.${o.id}`;
  const maxDurationMs =
    o.maxDuration === undefined || o.maxDuration === "unbounded"
      ? Number.POSITIVE_INFINITY
      : at(`${path}.maxDuration`, () => parseDuration(o.maxDuration as string | number));
  const minDurationMs =
    o.minDuration !== undefined ? at(`${path}.minDuration`, () => parseDuration(o.minDuration as string | number)) : 0;
  if (minDurationMs > maxDurationMs) {
    issues.push({
      operationId: o.id,
      severity: "error",
      message: `Operation "${o.id}" has minDuration greater than maxDuration.`,
    });
  }

  let queueDelay = { minMs: 0, maxMs: 0 };
  if (o.queueDelay !== undefined) {
    if (typeof o.queueDelay === "object") {
      const q = o.queueDelay;
      const maxMs = at(`${path}.queueDelay.max`, () => parseDuration(q.max));
      const minMs =
        q.min !== undefined ? at(`${path}.queueDelay.min`, () => parseDuration(q.min as string | number)) : 0;
      if (minMs > maxMs) {
        issues.push({
          operationId: o.id,
          severity: "error",
          message: `Operation "${o.id}" has queueDelay.min greater than queueDelay.max.`,
        });
      }
      queueDelay = { minMs: Math.min(minMs, maxMs), maxMs };
    } else {
      const fixed = at(`${path}.queueDelay`, () => parseDuration(o.queueDelay as string | number));
      queueDelay = { minMs: fixed, maxMs: fixed };
    }
  }

  let retry: RetryPolicy = { maxAttempts: 1, backoffsMs: [] };
  if (o.retry) {
    if (o.retry.maxAttempts === "unbounded") {
      retry = { maxAttempts: Number.POSITIVE_INFINITY, backoffsMs: [] };
    } else {
      enforceLimit("maxRetryAttempts", limits, o.retry.maxAttempts);
      retry = {
        maxAttempts: o.retry.maxAttempts,
        backoffsMs: expandBackoffs(o.retry.backoff, o.retry.maxAttempts - 1, `${path}.retry.backoff`),
      };
    }
  }

  const dependsOn = o.dependsOn ?? [];
  enforceLimit("maxDependenciesPerNode", limits, dependsOn.length);
  const reqInputs = o.requiredResources ?? [];
  enforceLimit("maxDependenciesPerNode", limits, reqInputs.length);

  const requiredResources: ResourceRequirement[] = reqInputs.map((req, index) => {
    const rpath = `${path}.requiredResources.${index}`;
    if (typeof req === "string") {
      return Object.freeze({ id: req, semantics: "ENTIRE_EXECUTION" as const, semanticsAssumed: true });
    }
    const semantics = req.semantics ?? "ENTIRE_EXECUTION";
    const out: {
      id: string;
      semantics: typeof semantics;
      semanticsAssumed: boolean;
      consumptionAtMs?: number;
      accessOffsetsMs?: number[];
      accessIntervalMs?: number;
    } = { id: req.id, semantics, semanticsAssumed: req.semantics === undefined };
    if (req.consumptionAt !== undefined) {
      out.consumptionAtMs = at(`${rpath}.consumptionAt`, () => parseDuration(req.consumptionAt as string | number));
    }
    if (req.accessOffsets !== undefined) {
      enforceLimit("maxAccessOffsets", limits, req.accessOffsets.length);
      out.accessOffsetsMs = req.accessOffsets.map((v, i) => at(`${rpath}.accessOffsets.${i}`, () => parseDuration(v)));
    }
    if (req.accessInterval !== undefined) {
      out.accessIntervalMs = at(`${rpath}.accessInterval`, () => parseDuration(req.accessInterval as string | number));
    }
    if (semantics === "AT_CONSUMPTION") {
      if (out.consumptionAtMs === undefined) {
        issues.push({
          operationId: o.id,
          resourceId: req.id,
          severity: "error",
          message: `Operation "${o.id}" uses AT_CONSUMPTION for "${req.id}" without consumptionAt.`,
        });
      } else if (out.consumptionAtMs > maxDurationMs) {
        issues.push({
          operationId: o.id,
          resourceId: req.id,
          severity: "error",
          message: `Operation "${o.id}" consumes "${req.id}" after its maxDuration.`,
        });
      }
    }
    if (semantics === "REPEATED_ACCESS") {
      if (out.accessOffsetsMs === undefined && out.accessIntervalMs === undefined) {
        issues.push({
          operationId: o.id,
          resourceId: req.id,
          severity: "error",
          message: `Operation "${o.id}" uses REPEATED_ACCESS for "${req.id}" without accessOffsets or accessInterval.`,
        });
      } else if (out.accessIntervalMs === 0) {
        issues.push({
          operationId: o.id,
          resourceId: req.id,
          severity: "error",
          message: `Operation "${o.id}" has accessInterval 0 for "${req.id}".`,
        });
      } else if ((out.accessOffsetsMs ?? []).some((v) => v > maxDurationMs)) {
        issues.push({
          operationId: o.id,
          resourceId: req.id,
          severity: "error",
          message: `Operation "${o.id}" accesses "${req.id}" after its maxDuration.`,
        });
      }
    }
    return Object.freeze(out);
  });

  const safetyBufferMs =
    o.safetyBuffer !== undefined
      ? at(`${path}.safetyBuffer`, () => parseDuration(o.safetyBuffer as string | number))
      : undefined;
  const earliestStart =
    o.earliestStart !== undefined
      ? at(`${path}.earliestStart`, () => resolveTimeRef(o.earliestStart as TimeRefInput, workflowStart))
      : undefined;
  const latestStart =
    o.latestStart !== undefined
      ? at(`${path}.latestStart`, () => resolveTimeRef(o.latestStart as TimeRefInput, workflowStart))
      : undefined;
  if (earliestStart !== undefined && latestStart !== undefined && earliestStart > latestStart) {
    issues.push({
      operationId: o.id,
      severity: "error",
      message: `Operation "${o.id}" has earliestStart after latestStart.`,
    });
  }

  return Object.freeze({
    id: o.id,
    kind: o.kind ?? "task",
    ...(o.description !== undefined ? { description: o.description } : {}),
    dependsOn: Object.freeze([...dependsOn]),
    ...(o.condition !== undefined ? { condition: o.condition } : {}),
    ...(earliestStart !== undefined ? { earliestStart } : {}),
    ...(latestStart !== undefined ? { latestStart } : {}),
    minDurationMs,
    maxDurationMs,
    queueDelay: Object.freeze(queueDelay),
    retry: Object.freeze({ maxAttempts: retry.maxAttempts, backoffsMs: Object.freeze([...retry.backoffsMs]) }),
    ...(safetyBufferMs !== undefined ? { safetyBufferMs } : {}),
    requiredResources: Object.freeze(requiredResources),
  });
}

function checkUnique(ids: readonly string[], what: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new InputValidationError(`Duplicate ${what} id "${id}".`, [`duplicate ${what}: ${id}`]);
    seen.add(id);
  }
}

/**
 * Validates untrusted model input and converts it to the normalized model.
 * Throws `InputValidationError` for malformed input and `LimitExceededError`
 * when a limit is exceeded. Semantic contract problems do not throw; they are
 * returned in `contractIssues` and reported as EG010 findings.
 */
export function normalizeModel(input: unknown, options: NormalizeOptions): Model {
  const limits = resolveLimits(options.limits);
  // Cheap size checks before deep validation.
  if (input && typeof input === "object") {
    const raw = input as { resources?: unknown; workflow?: { operations?: unknown; checkpoints?: unknown } };
    if (Array.isArray(raw.resources)) enforceLimit("maxResources", limits, raw.resources.length);
    if (raw.workflow && Array.isArray(raw.workflow.operations))
      enforceLimit("maxOperations", limits, raw.workflow.operations.length);
    if (raw.workflow && Array.isArray(raw.workflow.checkpoints))
      enforceLimit("maxCheckpoints", limits, raw.workflow.checkpoints.length);
  }
  const parsed = parseWith(ModelInputSchema, input, "model");
  const issues: ContractIssue[] = [];

  const startAt =
    parsed.workflow.startAt !== undefined
      ? at("workflow.startAt", () => parseTimestamp(parsed.workflow.startAt as string | number | Date))
      : options.now;

  checkUnique(
    parsed.resources.map((r) => r.id),
    "resource",
  );
  checkUnique(
    parsed.workflow.operations.map((o) => o.id),
    "operation",
  );
  checkUnique(
    (parsed.workflow.checkpoints ?? []).map((c) => c.id),
    "checkpoint",
  );

  const resources = parsed.resources.map((r) => {
    enforceLimit("maxDependenciesPerNode", limits, r.dependencies?.length ?? 0);
    return normalizeResource(r, startAt, issues);
  });
  const operations = parsed.workflow.operations.map((o) => normalizeOperation(o, startAt, limits, issues));
  const checkpoints = (parsed.workflow.checkpoints ?? []).map((c) =>
    Object.freeze({
      id: c.id,
      after: c.after,
      maxResumeDelayMs:
        c.maxResumeDelay === "unbounded"
          ? Number.POSITIVE_INFINITY
          : at(`workflow.checkpoints.${c.id}.maxResumeDelay`, () => parseDuration(c.maxResumeDelay as string | number)),
    }),
  );

  const workflow: Workflow = Object.freeze({
    id: parsed.workflow.id,
    startAt,
    operations: Object.freeze(operations),
    checkpoints: Object.freeze(checkpoints),
  });

  return Object.freeze({
    version: 1 as const,
    resources: Object.freeze(resources),
    workflow,
    options: Object.freeze({
      clockSkewToleranceMs:
        parsed.options?.clockSkewTolerance !== undefined
          ? at("options.clockSkewTolerance", () => parseDuration(parsed.options?.clockSkewTolerance as string | number))
          : 0,
      defaultSafetyBufferMs:
        parsed.options?.defaultSafetyBuffer !== undefined
          ? at("options.defaultSafetyBuffer", () =>
              parseDuration(parsed.options?.defaultSafetyBuffer as string | number),
            )
          : 0,
    }),
    contractIssues: Object.freeze(issues),
  });
}
