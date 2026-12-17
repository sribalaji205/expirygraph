import { z } from "zod";
import {
  CheckpointInputSchema,
  IdSchema,
  ModelOptionsInputSchema,
  normalizeModel,
  OperationInputSchema,
  parseWith,
  ResourceInputSchema,
  TimestampInputSchema,
} from "../model/schema.js";
import { systemClock } from "../time/clock.js";
import { parseTimestamp } from "../time/timestamp.js";
import { evaluateModel, type ValidateOptions, type ValidationReport } from "./validate.js";

/** A saved checkpoint: the resources it captured and the steps left to run. */
export const CheckpointStateInputSchema = z.strictObject({
  id: IdSchema,
  capturedAt: TimestampInputSchema.optional(),
  resources: z.array(ResourceInputSchema),
  remaining: z
    .strictObject({
      operations: z.array(OperationInputSchema),
      checkpoints: z.array(CheckpointInputSchema).optional(),
    })
    .optional(),
  options: ModelOptionsInputSchema.optional(),
});
export type CheckpointStateInput = z.input<typeof CheckpointStateInputSchema>;

/**
 * Validates resuming from a checkpoint at `resumeAt` (default: the clock).
 *
 * Every captured resource that is expired at resume is reported as EG009
 * (STALE_CHECKPOINT_RESOURCE). When `remaining` operations are given, they are
 * evaluated as a workflow starting at `resumeAt`, so resources that will expire
 * before a remaining step needs them are reported too.
 *
 * A captured resource with a `ttl` but no `createdAt` or `expiresAt` has an
 * unknown issue time; its expiry is treated as UNKNOWN rather than assuming it
 * was issued at resume, which could hide staleness.
 */
export function validateCheckpoint(
  input: CheckpointStateInput | unknown,
  options: ValidateOptions & { readonly resumeAt?: number | string } = {},
): ValidationReport {
  const parsed = parseWith(CheckpointStateInputSchema, input, "checkpoint");
  const resumeAt =
    options.resumeAt !== undefined ? parseTimestamp(options.resumeAt) : (options.clock ?? systemClock).now();
  const resources = parsed.resources.map((r) =>
    r.ttl !== undefined && r.createdAt === undefined && r.expiresAt === undefined && r.expiration !== "NEVER"
      ? (() => {
          const { ttl: _ttl, expiration: _e, ...rest } = r;
          return { ...rest, expiration: "UNKNOWN" as const };
        })()
      : r,
  );
  const model = normalizeModel(
    {
      version: 1,
      resources,
      workflow: {
        id: parsed.id,
        startAt: resumeAt,
        operations: parsed.remaining?.operations ?? [],
        ...(parsed.remaining?.checkpoints ? { checkpoints: parsed.remaining.checkpoints } : {}),
      },
      ...(parsed.options ? { options: parsed.options } : {}),
    },
    { now: resumeAt, ...(options.limits ? { limits: options.limits } : {}) },
  );
  return evaluateModel(model, {
    ...options,
    now: resumeAt,
    checkpoint: { id: parsed.id, resumeAt, resourceIds: new Set(parsed.resources.map((r) => r.id)) },
  });
}
