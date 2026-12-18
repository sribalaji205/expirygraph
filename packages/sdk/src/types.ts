import type {
  ConsumptionSemantics,
  DurationInput,
  OperationInput,
  Resource,
  TimeRefInput,
  ValidationReport,
  Verdict,
  WorkflowInput,
} from "@expirygraph/core";

/**
 * A resource requirement with its consumption semantics stated explicitly.
 * The SDK has no default: every requirement must say when the resource has to
 * be valid.
 */
export interface RequirementSpec {
  readonly id: string;
  readonly semantics: ConsumptionSemantics;
  /** For AT_CONSUMPTION: offset from the operation's start. */
  readonly consumptionAt?: DurationInput;
  /** For REPEATED_ACCESS: offsets from the operation's start. */
  readonly accessOffsets?: readonly DurationInput[];
  /** For REPEATED_ACCESS: access every interval while the operation runs. */
  readonly accessInterval?: DurationInput;
}

/** An operation whose requirements all declare their semantics. */
export type OperationSpec = Omit<OperationInput, "requiredResources"> & {
  readonly requiredResources?: readonly RequirementSpec[];
};

/** A workflow whose operations all declare their requirement semantics. */
export type WorkflowSpec = Omit<WorkflowInput, "operations"> & {
  readonly operations: readonly OperationSpec[];
};

/** A checkpoint to resume from: which registered resources it captured and what is left to run. */
export interface CheckpointSpec {
  readonly id: string;
  /** Ids of registered resources the checkpoint holds. */
  readonly resources: readonly string[];
  /** Operations still to run after resuming, with explicit semantics. */
  readonly remaining?: readonly OperationSpec[];
  /** Resume instant; defaults to the clock's current time. */
  readonly resumeAt?: number | string;
}

/** Result of a validation through the SDK. */
export interface SdkValidationResult {
  readonly report: ValidationReport;
  /** True when the report came from the cache instead of a new evaluation. */
  readonly cached: boolean;
  /**
   * The verdict stays the same until this instant (ISO, exclusive) unless
   * resource metadata changes. `null` means no time boundary was found: only a
   * metadata change can alter it. Numbers in a cached report (available
   * lifetime, `evaluatedAt`) are from the original evaluation.
   */
  readonly validUntil: string | null;
}

/** What a refresh handler returns: the new lifetime of the refreshed resource. */
export interface RefreshedLifetime {
  readonly expiresAt?: TimeRefInput;
  readonly ttl?: DurationInput;
  /** Defaults to the current instant: a refreshed resource is newly issued. */
  readonly createdAt?: TimeRefInput;
  /** Safe metadata to keep (sanitized; secret-looking values are dropped). */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface RefreshRequest {
  readonly resourceId: string;
  readonly resourceType: string;
  /** 1-based attempt number. */
  readonly attempt: number;
  /** Aborted when the attempt times out. */
  readonly signal: AbortSignal;
  /** The finding that triggered the refresh. */
  readonly trigger: { readonly ruleId: string; readonly code: string; readonly deficitMs: number | null };
}

/**
 * Application code that refreshes a resource (for example re-signs a URL) and
 * returns its new lifetime. Return `null` when it could not refresh. The SDK
 * never refreshes anything on its own and makes no network requests; this
 * callback is the application's explicit authorization.
 */
export type RefreshHandler = (request: RefreshRequest) => RefreshedLifetime | null | Promise<RefreshedLifetime | null>;

export interface RefreshHandlerOptions {
  /** Attempts per resource per refresh call (1–5). Default 2. */
  readonly maxAttempts?: number;
  /** Per-attempt timeout in ms (1 ms – 5 min). Default 10 000. */
  readonly timeoutMs?: number;
}

export interface RefreshRecord {
  readonly resourceId: string;
  readonly outcome: "refreshed" | "failed" | "skipped";
  readonly attempts: number;
  readonly reason?: string;
}

export interface RefreshAndRevalidateResult {
  readonly before: SdkValidationResult;
  /** Present when at least one resource was refreshed: always a new evaluation. */
  readonly after?: SdkValidationResult;
  readonly refreshed: readonly RefreshRecord[];
  /** Verdict to act on: `after` when revalidated, else `before`. */
  readonly verdict: Verdict;
}

export type ExpiryGraphEvent =
  | { readonly type: "resource.registered"; readonly resourceId: string; readonly version: number }
  | { readonly type: "resource.updated"; readonly resourceId: string; readonly version: number }
  | { readonly type: "resource.removed"; readonly resourceId: string }
  | {
      readonly type: "validation.completed";
      readonly target: "operation" | "workflow" | "checkpoint";
      readonly targetId: string;
      readonly verdict: Verdict;
      readonly cached: boolean;
      readonly violations: number;
      readonly unknowns: number;
    }
  | { readonly type: "refresh.attempted"; readonly resourceId: string; readonly attempt: number }
  | { readonly type: "refresh.succeeded"; readonly resourceId: string; readonly attempts: number }
  | { readonly type: "refresh.failed"; readonly resourceId: string; readonly attempts: number; readonly reason: string }
  | { readonly type: "refresh.skipped"; readonly resourceId: string; readonly reason: string };

export type ExpiryGraphEventType = ExpiryGraphEvent["type"];
export type ExpiryGraphListener = (event: ExpiryGraphEvent) => void;

/** Remaining lifetime of a registered resource. */
export interface ResourceLifetime {
  readonly resourceId: string;
  readonly status: "known" | "never" | "unknown";
  /** Milliseconds until the effective expiry (negative when expired), `null` when unknown or never. */
  readonly remainingMs: number | null;
  readonly effectiveExpiresAt: string | null;
  readonly boundBy: readonly string[];
  readonly expired: boolean;
}

export type { Resource };
