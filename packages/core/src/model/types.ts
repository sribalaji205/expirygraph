/**
 * Normalized domain model. All instants are epoch milliseconds and all
 * durations are milliseconds. `Number.POSITIVE_INFINITY` means unbounded.
 */

export const VERDICTS = ["VALID", "VIOLATION", "UNKNOWN"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const SEVERITIES = ["error", "warning", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** How a resource's own expiry is defined. */
export const EXPIRATION_KINDS = ["ABSOLUTE", "TTL", "NEVER", "UNKNOWN"] as const;
export type ExpirationKind = (typeof EXPIRATION_KINDS)[number];

/** How a dependency affects the dependent resource's validity. */
export const DEPENDENCY_RELATIONS = ["BOUNDED_BY", "REQUIRED_AT_ISSUE", "INFORMATIONAL"] as const;
export type DependencyRelation = (typeof DEPENDENCY_RELATIONS)[number];

/** When an operation needs a resource to be valid. */
export const CONSUMPTION_SEMANTICS = ["START_ONLY", "ENTIRE_EXECUTION", "AT_CONSUMPTION", "REPEATED_ACCESS"] as const;
export type ConsumptionSemantics = (typeof CONSUMPTION_SEMANTICS)[number];

export const OPERATION_KINDS = ["task", "queue", "approval", "schedule", "checkpoint-resume"] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

export const PROVENANCE_SOURCES = ["explicit", "adapter", "inferred"] as const;
export type ProvenanceSource = (typeof PROVENANCE_SOURCES)[number];

export type SafeMetadataValue = string | number | boolean;
export type SafeMetadata = Readonly<Record<string, SafeMetadataValue>>;

export interface ResourceDependency {
  readonly id: string;
  readonly relation: DependencyRelation;
  /** True when the relation was not declared and the strict default (BOUNDED_BY) was used. */
  readonly relationAssumed: boolean;
}

export interface RefreshCapability {
  readonly refreshable: boolean;
  readonly maxRefreshes?: number;
  readonly lifetimeAfterRefreshMs?: number;
}

export interface Provenance {
  readonly source: ProvenanceSource;
  readonly detail?: string;
}

export interface Resource {
  readonly id: string;
  readonly type: string;
  /** Issue instant. `null` only when unknown and not needed. */
  readonly createdAt: number | null;
  /** True when `createdAt` was not given and defaulted to the workflow start. */
  readonly createdAtAssumed: boolean;
  readonly expiresAt: number | null;
  readonly ttlMs: number | null;
  readonly expiration: ExpirationKind;
  readonly dependencies: readonly ResourceDependency[];
  readonly refresh?: RefreshCapability;
  readonly provenance: Provenance;
  readonly metadata?: SafeMetadata;
}

export interface QueueDelay {
  readonly minMs: number;
  readonly maxMs: number;
}

export interface RetryPolicy {
  /** Total attempts including the first. `Infinity` means unbounded. */
  readonly maxAttempts: number;
  /** Delay before attempt 2, 3, … (length `maxAttempts - 1` when bounded). */
  readonly backoffsMs: readonly number[];
}

export interface ResourceRequirement {
  readonly id: string;
  readonly semantics: ConsumptionSemantics;
  /** True when semantics were not declared and the conservative default was used. */
  readonly semanticsAssumed: boolean;
  readonly consumptionAtMs?: number;
  readonly accessOffsetsMs?: readonly number[];
  readonly accessIntervalMs?: number;
}

export interface Operation {
  readonly id: string;
  readonly kind: OperationKind;
  readonly description?: string;
  readonly dependsOn: readonly string[];
  readonly condition?: string;
  readonly earliestStart?: number;
  readonly latestStart?: number;
  readonly minDurationMs: number;
  /** `Infinity` when not declared (unbounded). */
  readonly maxDurationMs: number;
  readonly queueDelay: QueueDelay;
  readonly retry: RetryPolicy;
  /** `undefined` means "use the workflow default". */
  readonly safetyBufferMs?: number;
  readonly requiredResources: readonly ResourceRequirement[];
}

export interface Checkpoint {
  readonly id: string;
  /** Operation after which the workflow may pause. */
  readonly after: string;
  readonly maxResumeDelayMs: number;
}

export interface Workflow {
  readonly id: string;
  readonly startAt: number;
  readonly operations: readonly Operation[];
  readonly checkpoints: readonly Checkpoint[];
}

export interface ModelOptions {
  readonly clockSkewToleranceMs: number;
  readonly defaultSafetyBufferMs: number;
}

/** A complete, normalized model ready for evaluation. */
export interface Model {
  readonly version: 1;
  readonly resources: readonly Resource[];
  readonly workflow: Workflow;
  readonly options: ModelOptions;
  /** Contract problems found while normalizing (become EG010 findings). */
  readonly contractIssues: readonly ContractIssue[];
}

export interface ContractIssue {
  readonly resourceId?: string;
  readonly operationId?: string;
  readonly severity: Severity;
  readonly message: string;
}

export const RECOMMENDATIONS = [
  "NONE",
  "REFRESH_RESOURCE",
  "EXTEND_LIFETIME",
  "REISSUE_CLOSER_TO_USE",
  "EXTEND_DEPENDENCY_LIFETIME",
  "REDUCE_QUEUE_DELAY",
  "BOUND_RETRIES",
  "BOUND_DURATION",
  "DECLARE_EXPIRY",
  "ADD_MISSING_DEFINITION",
  "BREAK_CYCLE",
  "FIX_CONTRACT",
  "REVALIDATE_AFTER_RESUME",
] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];

export interface Remediation {
  readonly action: Recommendation;
  readonly description: string;
}

/** Facts supporting a finding. Instants are ISO strings; durations are ms. */
export interface Evidence {
  readonly evaluatedAt?: string | undefined;
  readonly requiredAt?: string | null | undefined;
  readonly effectiveExpiresAt?: string | null | undefined;
  readonly ownExpiresAt?: string | null | undefined;
  readonly earliestRelevantAt?: string | null | undefined;
  readonly latestRelevantAt?: string | null | undefined;
  readonly availableLifetimeMs?: number | null | undefined;
  readonly requiredLifetimeMs?: number | null | undefined;
  readonly deficitMs?: number | null | undefined;
  readonly unbounded?: boolean | undefined;
  readonly semantics?: ConsumptionSemantics | undefined;
  readonly safetyBufferMs?: number | undefined;
  readonly clockSkewToleranceMs?: number | undefined;
  readonly queueDelayMs?: number | undefined;
  readonly approvalDelayMs?: number | undefined;
  readonly retryWindowMs?: number | undefined;
  readonly checkpointDelayMs?: number | undefined;
  readonly attempts?: number | undefined;
  readonly unboundedOperations?: readonly string[] | undefined;
  readonly involvedIds?: readonly string[] | undefined;
  readonly boundedBy?: string | undefined;
  readonly condition?: string | undefined;
  readonly suppressedRules?: readonly string[] | undefined;
  readonly [key: string]: unknown;
}

export interface Finding {
  readonly ruleId: string;
  readonly code: string;
  readonly severity: Severity;
  readonly verdict: Verdict;
  readonly resourceId?: string;
  readonly operationId?: string;
  readonly workflowId?: string;
  readonly message: string;
  readonly dependencyPath: readonly string[];
  readonly evidence: Evidence;
  readonly assumptions: readonly string[];
  readonly remediation: Remediation;
}
