import {
  type Analysis,
  analyzeModel,
  type CheckpointStateInput,
  fixedClock,
  InputValidationError,
  type Model,
  normalizeModel,
  parseTimestamp,
  type ValidationReport,
  validateCheckpoint,
  validateWorkflow,
} from "@expirygraph/core";

/**
 * A configuration document is either a workflow model (`resources`,
 * `workflow`, `options`) or a saved checkpoint (`checkpoint`, `resumeAt`).
 */
export type ConfigDocument =
  | { readonly kind: "workflow"; readonly input: Record<string, unknown> }
  | {
      readonly kind: "checkpoint";
      readonly checkpoint: CheckpointStateInput;
      readonly resumeAt: string | number | undefined;
    };

const CHECKPOINT_KEYS = new Set(["version", "checkpoint", "resumeAt"]);

/** Classifies a parsed configuration. Throws `InputValidationError` for unknown top-level keys. */
export function classifyDocument(data: unknown): ConfigDocument {
  const obj = data as Record<string, unknown>;
  if (!Object.hasOwn(obj, "checkpoint")) return { kind: "workflow", input: obj };
  const extra = Object.keys(obj).filter((k) => !CHECKPOINT_KEYS.has(k));
  if (extra.length > 0) {
    throw new InputValidationError(
      `A checkpoint file may only contain version, checkpoint and resumeAt; found: ${extra.join(", ")}.`,
      extra.map((k) => `${k}: unknown top-level key in a checkpoint file`),
    );
  }
  if (obj.version !== undefined && obj.version !== 1) {
    throw new InputValidationError("version: must be 1", ["version: must be 1"]);
  }
  const resumeAt = obj.resumeAt;
  if (resumeAt !== undefined && typeof resumeAt !== "string" && typeof resumeAt !== "number") {
    throw new InputValidationError("resumeAt: must be an ISO-8601 timestamp or epoch milliseconds", [
      "resumeAt: must be an ISO-8601 timestamp or epoch milliseconds",
    ]);
  }
  return { kind: "checkpoint", checkpoint: obj.checkpoint as CheckpointStateInput, resumeAt };
}

/** Runs validation for a configuration document at `now` (epoch ms). */
export function evaluateDocument(doc: ConfigDocument, now: number): ValidationReport {
  const clock = fixedClock(now);
  if (doc.kind === "workflow") return validateWorkflow(doc.input, { clock });
  return validateCheckpoint(doc.checkpoint, {
    clock,
    resumeAt: doc.resumeAt !== undefined ? parseTimestamp(doc.resumeAt) : now,
  });
}

/** Normalized model plus analysis for a workflow document (used by `graph` and `simulate`). */
export function analyzeWorkflowDocument(
  doc: Extract<ConfigDocument, { kind: "workflow" }>,
  now: number,
): { model: Model; analysis: Analysis } {
  const model = normalizeModel(doc.input, { now });
  return { model, analysis: analyzeModel(model, now) };
}
