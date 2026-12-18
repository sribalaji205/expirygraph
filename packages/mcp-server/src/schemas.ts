import {
  CONSUMPTION_SEMANTICS,
  DEPENDENCY_RELATIONS,
  EXPIRATION_KINDS,
  ID_PATTERN,
  OPERATION_KINDS,
} from "@expirygraph/core";
import { z } from "zod";

// Tool input schemas. Objects are strict so a misspelled field is an error,
// not a silently ignored value. Core validates again when the SDK stores or
// evaluates anything, so these only shape what an agent can send.

const Id = z.string().regex(ID_PATTERN, "must match [A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}");
const Duration = z.union([z.number().nonnegative(), z.string().min(1).max(64)]);
const Timestamp = z.union([z.number().int(), z.string().min(1).max(64)]);
const TimeRef = z.union([Timestamp, z.strictObject({ offset: Duration })]);
const Unbounded = z.literal("unbounded");
const MetadataValue = z.union([z.string().max(256), z.number(), z.boolean()]);

const Dependency = z.union([Id, z.strictObject({ id: Id, relation: z.enum(DEPENDENCY_RELATIONS).optional() })]);

const resourceFields = {
  type: z.string().min(1).max(64).describe("Resource kind, for example s3-presigned-url, aws-sts, jwt, redis-key."),
  createdAt: TimeRef.optional().describe("When it was issued (ISO-8601, epoch ms, or {offset} from now)."),
  expiresAt: TimeRef.optional().describe("Absolute expiry (ISO-8601, epoch ms, or {offset} from now)."),
  ttl: Duration.optional().describe('Lifetime from createdAt (or now), e.g. "30m", "PT1H", or ms.'),
  expiration: z.enum(EXPIRATION_KINDS).optional(),
  dependencies: z
    .array(Dependency)
    .max(100)
    .optional()
    .describe("Resources this one depends on; BOUNDED_BY means it cannot outlive them."),
  refresh: z
    .strictObject({
      refreshable: z.boolean(),
      maxRefreshes: z.number().int().nonnegative().optional(),
      lifetimeAfterRefresh: Duration.optional(),
    })
    .optional(),
  metadata: z
    .record(z.string().max(64), MetadataValue)
    .optional()
    .describe("Safe descriptive metadata only. Tokens, keys and signed URLs are refused."),
};

export const RegisterResourceInput = { id: Id, ...resourceFields };

export const UpdateResourceInput = {
  id: Id,
  patch: z.strictObject({
    type: resourceFields.type.optional(),
    createdAt: resourceFields.createdAt,
    expiresAt: resourceFields.expiresAt,
    ttl: resourceFields.ttl,
    expiration: resourceFields.expiration,
    dependencies: resourceFields.dependencies,
    refresh: resourceFields.refresh,
    metadata: resourceFields.metadata,
  }),
};

export const ListResourcesInput = {};

export const CheckResourceInput = {
  id: Id,
  requiredFor: Duration.optional().describe("How long from now the resource must stay valid, e.g. '5m'."),
  requiredUntil: TimeRef.optional().describe("Instant until which the resource must stay valid."),
};

const Requirement = z.strictObject({
  id: Id,
  semantics: z.enum(CONSUMPTION_SEMANTICS).describe("When the resource must be valid. Required: there is no default."),
  consumptionAt: Duration.optional(),
  accessOffsets: z.array(Duration).max(1000).optional(),
  accessInterval: Duration.optional(),
});

export const Operation = z.strictObject({
  id: Id,
  kind: z.enum(OPERATION_KINDS).optional(),
  description: z.string().max(512).optional(),
  dependsOn: z.array(Id).max(1000).optional(),
  condition: z.string().min(1).max(128).optional(),
  earliestStart: TimeRef.optional(),
  latestStart: TimeRef.optional(),
  minDuration: Duration.optional(),
  maxDuration: z.union([Duration, Unbounded]).optional(),
  queueDelay: z.union([Duration, z.strictObject({ min: Duration.optional(), max: Duration })]).optional(),
  retry: z
    .strictObject({
      maxAttempts: z.union([z.number().int().min(1), Unbounded]),
      backoff: z
        .union([
          Duration,
          z.strictObject({
            initial: Duration,
            multiplier: z.number().min(1).max(100).optional(),
            max: Duration.optional(),
          }),
        ])
        .optional(),
    })
    .optional(),
  safetyBuffer: Duration.optional(),
  requiredResources: z.array(Requirement).max(1000).optional(),
});

export const Workflow = z.strictObject({
  id: Id,
  startAt: Timestamp.optional(),
  operations: z.array(Operation).min(1),
  checkpoints: z
    .array(z.strictObject({ id: Id, after: Id, maxResumeDelay: z.union([Duration, Unbounded]) }))
    .optional(),
});

export const ValidateOperationInput = {
  operation: Operation,
  startAt: Timestamp.optional().describe("When the operation starts; defaults to now."),
};

export const ValidateWorkflowInput = { workflow: Workflow };

export const ValidateCheckpointInput = {
  checkpoint: z.strictObject({
    id: Id,
    resources: z.array(Id).min(1).max(1000).describe("Ids of registered resources the checkpoint holds."),
    remaining: z.array(Operation).optional().describe("Operations still to run after resuming."),
    resumeAt: Timestamp.optional().describe("Resume instant; defaults to now."),
  }),
};

export const RecommendRefreshInput = {
  operation: Operation.optional(),
  workflow: Workflow.optional(),
  startAt: Timestamp.optional(),
};

export const ExplainViolationInput = {
  rule: z.string().min(1).max(64).describe("Rule id (EG003) or code (DEPENDENCY_EXPIRES_EARLIER)."),
};
