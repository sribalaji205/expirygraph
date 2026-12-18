import type { ResourceInput } from "@expirygraph/core";

/** The source patterns the analyzer recognises. Anything else is not analysed. */
export const PATTERN_IDS = [
  "aws-s3-presign",
  "jwt-jsonwebtoken",
  "jwt-jose",
  "redis-ttl",
  "queue-bullmq-delay",
  "queue-sqs-delay",
  "timeout-temporal-activity",
  "timeout-step-functions-task",
] as const;
export type PatternId = (typeof PATTERN_IDS)[number];

/**
 * How a value was obtained:
 * - `literal`: written in the call itself (`expiresIn: 900`, `60 * 15`);
 * - `const`: an identifier resolved to a single same-file `const` with a literal value;
 * - `library-default`: the option is omitted and the library's documented default applies.
 */
export type ValueSource = "literal" | "const" | "library-default";

/** `explicit` for literals in the call; `inferred` for resolved constants and library defaults. */
export type Certainty = "explicit" | "inferred";

export interface SourceLocation {
  /** Path relative to the analysis root, with forward slashes. */
  readonly file: string;
  /** 1-based line. */
  readonly line: number;
  /** 1-based column. */
  readonly column: number;
}

/** A lifetime of a resource created in source: a presigned URL, a JWT, a Redis key. */
export interface ResourceFact extends SourceLocation {
  readonly kind: "resource";
  readonly pattern: PatternId;
  /** The resource id used in the generated configuration. */
  readonly resourceId: string;
  /** Resource type for the generated configuration (s3-presigned-url, jwt, redis-key). */
  readonly resourceType: string;
  /** Relative lifetime in milliseconds, when the source states one. */
  readonly ttlMs?: number;
  /** Absolute expiry instant (epoch milliseconds), when the source states one. */
  readonly expiresAtMs?: number;
  readonly certainty: Certainty;
  readonly source: ValueSource;
  readonly notes: readonly string[];
}

/** A minimum delay before a queued job runs (BullMQ `delay`, SQS `DelaySeconds`). */
export interface QueueDelayFact extends SourceLocation {
  readonly kind: "queue-delay";
  readonly pattern: PatternId;
  /** Suggested operation id for the generated hint. */
  readonly operationId: string;
  readonly minDelayMs: number;
  /** Resource ids (from facts in the same file) whose values are passed in the job data. */
  readonly carriesResources: readonly string[];
  readonly certainty: Certainty;
  readonly source: ValueSource;
  readonly notes: readonly string[];
}

/** A configured upper bound on how long an operation may run. */
export interface TimeoutFact extends SourceLocation {
  readonly kind: "timeout";
  readonly pattern: PatternId;
  readonly operationId: string;
  readonly maxDurationMs: number;
  readonly certainty: Certainty;
  readonly source: ValueSource;
  readonly notes: readonly string[];
}

export type AnalyzerFact = ResourceFact | QueueDelayFact | TimeoutFact;

/** A recognised call whose lifetime value cannot be determined statically. */
export interface CoverageLimitation extends SourceLocation {
  readonly pattern: PatternId;
  readonly verdict: "UNKNOWN";
  readonly reason: string;
}

export interface SkippedFile {
  readonly file: string;
  readonly reason: string;
}

/** Operation-level hints; the analyzer does not know execution order, so it does not build a workflow. */
export interface OperationHint {
  readonly operationId: string;
  readonly queueDelay?: { readonly min: string };
  readonly maxDuration?: string;
  readonly requiredResources?: readonly string[];
  readonly from: SourceLocation & { readonly pattern: PatternId };
}

export interface PatternInfo {
  readonly id: PatternId;
  readonly description: string;
}

export interface AnalyzerReport {
  readonly schemaVersion: 1;
  readonly tool: "expirygraph-analyzer-typescript";
  readonly filesScanned: number;
  readonly filesSkipped: readonly SkippedFile[];
  readonly patterns: readonly PatternInfo[];
  readonly facts: readonly AnalyzerFact[];
  readonly limitations: readonly CoverageLimitation[];
  /** A partial configuration: resources only. Add a workflow before running `expirygraph check`. */
  readonly config: { readonly version: 1; readonly resources: readonly ResourceInput[] };
  readonly operationHints: readonly OperationHint[];
  /** States what the analysis does not cover. */
  readonly scope: string;
}

export interface AnalyzeOptions {
  /** Paths in the report are relative to this directory. Defaults to the current working directory. */
  readonly root?: string;
  /** Stop after this many files (default 10 000). */
  readonly maxFiles?: number;
  /** Skip files larger than this (default 1 MiB). */
  readonly maxFileBytes?: number;
}

/** An in-memory source file, for analysing code that is not on disk. */
export interface SourceInput {
  readonly file: string;
  readonly text: string;
}
