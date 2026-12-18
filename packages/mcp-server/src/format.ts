import type { Finding, ValidationReport } from "@expirygraph/core";
import type { Resource, ResourceLifetime, SdkValidationResult } from "@expirygraph/sdk";
import { safeText } from "./errors.js";

/** A finding as agents receive it: flat, machine-readable, with secrets redacted. */
export interface AgentFinding {
  readonly ruleId: string;
  readonly code: string;
  readonly verdict: string;
  readonly severity: string;
  readonly resourceId: string | null;
  readonly operationId: string | null;
  readonly availableLifetimeMs: number | null;
  readonly requiredLifetimeMs: number | null;
  readonly deficitMs: number | null;
  readonly requiredAt: string | null;
  readonly effectiveExpiresAt: string | null;
  readonly dependencyPath: readonly string[];
  readonly recommendation: string;
  readonly explanation: string;
  readonly remediation: string;
  readonly assumptions: readonly string[];
}

export function toAgentFinding(f: Finding): AgentFinding {
  return {
    ruleId: f.ruleId,
    code: f.code,
    verdict: f.verdict,
    severity: f.severity,
    resourceId: f.resourceId ?? null,
    operationId: f.operationId ?? null,
    availableLifetimeMs: f.evidence.availableLifetimeMs ?? null,
    requiredLifetimeMs: f.evidence.requiredLifetimeMs ?? null,
    deficitMs: f.evidence.deficitMs ?? null,
    requiredAt: f.evidence.requiredAt ?? null,
    effectiveExpiresAt: f.evidence.effectiveExpiresAt ?? null,
    dependencyPath: f.dependencyPath,
    recommendation: f.remediation.action,
    explanation: safeText(f.message, 1000),
    remediation: safeText(f.remediation.description, 500),
    assumptions: f.assumptions.map((a) => safeText(a, 300)),
  };
}

/**
 * The verdict of a validation, with the most important finding's numbers
 * lifted to the top level (the shape agents branch on), plus every finding.
 */
export function validationResult(target: string, targetId: string, result: SdkValidationResult) {
  const report: ValidationReport = result.report;
  const findings = report.findings.filter((f) => f.verdict !== "VALID").map(toAgentFinding);
  const primary = findings.find((f) => f.verdict === "VIOLATION") ?? findings.find((f) => f.verdict === "UNKNOWN");
  return {
    verdict: report.verdict,
    target,
    targetId,
    resourceId: primary?.resourceId ?? null,
    operationId: primary?.operationId ?? null,
    availableLifetimeMs: primary?.availableLifetimeMs ?? null,
    requiredLifetimeMs: primary?.requiredLifetimeMs ?? null,
    deficitMs: primary?.deficitMs ?? null,
    recommendation: primary?.recommendation ?? "NONE",
    summary: report.summary,
    evaluatedAt: report.evaluatedAt,
    validUntil: result.validUntil,
    cached: result.cached,
    findings,
  };
}

export function resourceSummary(resource: Resource, lifetime: ResourceLifetime) {
  return {
    id: resource.id,
    type: resource.type,
    status: lifetime.status,
    expired: lifetime.expired,
    remainingMs: lifetime.remainingMs,
    effectiveExpiresAt: lifetime.effectiveExpiresAt,
    boundBy: lifetime.boundBy,
    dependencies: resource.dependencies.map((d) => ({ id: d.id, relation: d.relation })),
  };
}

/** Short human-readable line for the text content block. */
export function verdictLine(result: ReturnType<typeof validationResult>): string {
  const head = `${result.verdict} for ${result.target} ${result.targetId}`;
  if (result.verdict === "VALID") return `${head}: all modelled lifetimes fit.`;
  const f = result.findings[0];
  if (!f) return head;
  return `${head}: ${f.ruleId} ${f.code} on ${f.resourceId ?? "?"}${f.deficitMs !== null ? `, short by ${f.deficitMs} ms` : ""}. Recommendation: ${f.recommendation}.`;
}
