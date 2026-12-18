import type { AnalyzerReport } from "@expirygraph/analyzer-typescript";
import { stringify } from "yaml";
import { duration, type Style, table } from "./style.js";

export type AnalyzerModule = typeof import("@expirygraph/analyzer-typescript");

/** Thrown when @expirygraph/analyzer-typescript is not installed next to the CLI. */
export class AnalyzerUnavailableError extends Error {
  constructor() {
    super("@expirygraph/analyzer-typescript is not installed.");
    this.name = "AnalyzerUnavailableError";
  }
}

/**
 * Loads the analyzer only when `expirygraph analyze` runs, so TypeScript is
 * never loaded for other commands, and the CLI works without the analyzer
 * installed (it is an optional peer dependency).
 */
export async function loadAnalyzer(): Promise<AnalyzerModule> {
  try {
    return await import("@expirygraph/analyzer-typescript");
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    if (e.code === "ERR_MODULE_NOT_FOUND" && String(e.message).includes("@expirygraph/analyzer-typescript")) {
      throw new AnalyzerUnavailableError();
    }
    throw error;
  }
}

export function analyzeJson(report: AnalyzerReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function analyzeYaml(report: AnalyzerReport): string {
  return stringify(report, { lineWidth: 0 });
}

export function analyzeText(report: AnalyzerReport, style: Style): string {
  const lines: string[] = [];
  lines.push(
    `${style.bold("ExpiryGraph analyze")} · ${report.filesScanned} file(s) scanned · ${report.facts.length} fact(s) · ` +
      `${report.limitations.length} not analysable (UNKNOWN)`,
  );
  if (report.facts.length > 0) {
    lines.push("", style.bold("Facts"));
    lines.push(
      ...table(
        report.facts.map((f) => {
          const where = `${f.file}:${f.line}:${f.column}`;
          const how = `${f.certainty} (${f.source})`;
          if (f.kind === "resource") {
            const value =
              f.ttlMs !== undefined
                ? `ttl ${duration(f.ttlMs)}`
                : `expires ${new Date(f.expiresAtMs ?? 0).toISOString()}`;
            return [where, f.pattern, f.resourceId, value, how];
          }
          if (f.kind === "queue-delay")
            return [where, f.pattern, f.operationId, `delay ≥ ${duration(f.minDelayMs)}`, how];
          return [where, f.pattern, f.operationId, `max ${duration(f.maxDurationMs)}`, how];
        }),
      ),
    );
  }
  if (report.limitations.length > 0) {
    lines.push("", style.bold("Not analysable (UNKNOWN)"));
    lines.push(...table(report.limitations.map((l) => [`${l.file}:${l.line}:${l.column}`, l.pattern, l.reason])));
  }
  const linked = report.operationHints.filter((h) => (h.requiredResources?.length ?? 0) > 0);
  if (linked.length > 0) {
    lines.push("", style.bold("Resources passed to queued jobs"));
    lines.push(...table(linked.map((h) => [h.operationId, `needs ${(h.requiredResources ?? []).join(", ")}`])));
  }
  if (report.filesSkipped.length > 0) {
    lines.push("", style.bold("Skipped"));
    lines.push(...table(report.filesSkipped.map((s) => [s.file, s.reason])));
  }
  lines.push(
    "",
    `Generated ${report.config.resources.length} resource contract(s) and ${report.operationHints.length} operation hint(s); ` +
      "print them with --format yaml and add a workflow before running expirygraph check.",
    style.dim(report.scope),
  );
  return `${lines.join("\n")}\n`;
}
