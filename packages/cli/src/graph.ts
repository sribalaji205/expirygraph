import { formatDuration, type Model, redactText, type ValidationReport } from "@expirygraph/core";

/** Escapes text for a quoted Mermaid label. */
function label(text: string): string {
  return redactText(text)
    .replace(/&/g, "#amp;")
    .replace(/"/g, "#quot;")
    .replace(/</g, "#lt;")
    .replace(/>/g, "#gt;")
    .replace(/[\r\n]+/g, " ");
}

function expiryText(r: Model["resources"][number]): string {
  switch (r.expiration) {
    case "NEVER":
      return "never expires";
    case "UNKNOWN":
      return "expiry unknown";
    case "TTL":
      return `ttl ${formatDuration(r.ttlMs ?? 0)}`;
    case "ABSOLUTE":
      return r.expiresAt !== null ? `expires ${new Date(r.expiresAt).toISOString()}` : "expires (missing)";
  }
}

/**
 * Mermaid flowchart of the workflow: resources (with their dependency
 * relations), operations (with ordering) and which operation requires which
 * resource under which semantics. Nodes named in VIOLATION or UNKNOWN findings
 * are highlighted. Node ids are generated (`r0`, `o0`) so user ids never need
 * Mermaid escaping.
 */
export function mermaidGraph(model: Model, report: ValidationReport): string {
  const rid = new Map(model.resources.map((r, i) => [r.id, `r${i}`]));
  const oid = new Map(model.workflow.operations.map((o, i) => [o.id, `o${i}`]));
  const lines: string[] = ["flowchart LR"];

  lines.push('  subgraph resources ["Resources"]');
  for (const r of model.resources) {
    lines.push(`    ${rid.get(r.id)}["${label(r.id)}<br/>${label(r.type)} · ${label(expiryText(r))}"]`);
  }
  lines.push("  end");

  lines.push(`  subgraph workflow ["Workflow: ${label(model.workflow.id)}"]`);
  for (const o of model.workflow.operations) {
    const dur =
      o.maxDurationMs === Number.POSITIVE_INFINITY ? "duration unbounded" : `max ${formatDuration(o.maxDurationMs)}`;
    const extras = [
      o.queueDelay.maxMs > 0 ? `queue ${formatDuration(o.queueDelay.maxMs)}` : null,
      o.retry.maxAttempts > 1
        ? `attempts ${Number.isFinite(o.retry.maxAttempts) ? o.retry.maxAttempts : "unbounded"}`
        : null,
      o.condition ? `if ${o.condition}` : null,
    ].filter((x): x is string => x !== null);
    const text = [o.id, `${o.kind} · ${dur}`, ...extras].map(label).join("<br/>");
    lines.push(`    ${oid.get(o.id)}["${text}"]`);
  }
  lines.push("  end");

  const missing = new Set<string>();
  const nodeFor = (id: string, map: Map<string, string>, prefix: string): string => {
    const known = map.get(id);
    if (known) return known;
    const ghost = `${prefix}${map.size + missing.size}`;
    if (!missing.has(id)) {
      missing.add(id);
      lines.push(`  ${ghost}["${label(id)}<br/>(not defined)"]:::missing`);
    }
    map.set(id, ghost);
    return ghost;
  };

  for (const r of model.resources) {
    for (const d of r.dependencies) {
      const arrow = d.relation === "INFORMATIONAL" ? "-.->" : "-->";
      lines.push(`  ${nodeFor(d.id, rid, "r")} ${arrow}|${d.relation}| ${rid.get(r.id)}`);
    }
  }
  for (const o of model.workflow.operations) {
    for (const dep of o.dependsOn) lines.push(`  ${nodeFor(dep, oid, "o")} --> ${oid.get(o.id)}`);
    for (const req of o.requiredResources) {
      lines.push(`  ${nodeFor(req.id, rid, "r")} -.->|${req.semantics}| ${oid.get(o.id)}`);
    }
  }

  const flagged = (verdict: "VIOLATION" | "UNKNOWN"): string[] => {
    const ids = new Set<string>();
    for (const f of report.findings) {
      if (f.verdict !== verdict || f.severity === "info") continue;
      const r = f.resourceId ? rid.get(f.resourceId) : undefined;
      const o = f.operationId ? oid.get(f.operationId) : undefined;
      if (r) ids.add(r);
      if (o) ids.add(o);
    }
    return [...ids];
  };
  const violations = flagged("VIOLATION");
  const unknowns = flagged("UNKNOWN").filter((id) => !violations.includes(id));

  lines.push("  classDef violation stroke:#d1242f,stroke-width:3px");
  lines.push("  classDef unknown stroke:#bf8700,stroke-width:3px,stroke-dasharray:4 3");
  lines.push("  classDef missing stroke:#6e7781,stroke-dasharray:2 2");
  if (violations.length > 0) lines.push(`  class ${violations.join(",")} violation`);
  if (unknowns.length > 0) lines.push(`  class ${unknowns.join(",")} unknown`);
  return `${lines.join("\n")}\n`;
}
