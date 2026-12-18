import {
  type Clock,
  findRule,
  formatTimestamp,
  isSensitiveKey,
  type Limits,
  looksSecret,
  parseDuration,
  type ResourceInput,
  RULE_CATALOG,
  resolveTimeRef,
  systemClock,
} from "@expirygraph/core";
import { ExpiryGraph, type OperationSpec, type WorkflowSpec } from "@expirygraph/sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { safeText, ToolError, toToolError } from "./errors.js";
import { resourceSummary, validationResult, verdictLine } from "./format.js";
import {
  CheckResourceInput,
  ExplainViolationInput,
  ListResourcesInput,
  RecommendRefreshInput,
  RegisterResourceInput,
  UpdateResourceInput,
  ValidateCheckpointInput,
  ValidateOperationInput,
  ValidateWorkflowInput,
} from "./schemas.js";
import { SERVER_NAME, VERSION } from "./version.js";

/** Graph limits for one MCP session. Smaller than the library defaults: agents call these tools in loops. */
export const DEFAULT_MCP_LIMITS: Limits = Object.freeze({
  maxResources: 1_000,
  maxOperations: 500,
  maxDependenciesPerNode: 100,
  maxGraphDepth: 200,
  maxRetryAttempts: 20,
  maxAccessOffsets: 200,
  maxCheckpoints: 100,
});

/** Largest accepted tool arguments, as serialized JSON (bytes of UTF-16 code units). */
export const DEFAULT_MAX_REQUEST_BYTES = 256 * 1024;

export interface ExpiryGraphServerOptions {
  /** Time source; defaults to the system clock. Tests and examples pin it. */
  readonly clock?: Clock;
  readonly limits?: Partial<Limits>;
  readonly maxRequestBytes?: number;
}

export interface ExpiryGraphServer {
  readonly server: McpServer;
  /** The session's in-memory graph. One per server instance; never shared. */
  readonly graph: ExpiryGraph;
}

const URL_WITH_QUERY = /\b[a-z][a-z0-9+.-]*:\/\/[^\s]*\?/i;

/**
 * Refuses anything that looks like a raw secret anywhere in the arguments:
 * tokens, keys, signed URLs, URLs with query strings, and values under
 * secret-sounding metadata keys. The error names the path, never the value.
 */
export function assertNoSecrets(value: unknown, path = "arguments", depth = 0): void {
  if (depth > 32) throw new ToolError("INVALID_INPUT", "Arguments are nested too deeply.");
  if (typeof value === "string") {
    if (looksSecret(value) || URL_WITH_QUERY.test(value)) {
      throw new ToolError(
        "SECRET_REFUSED",
        `${path} looks like a token, key or signed URL. Send lifetime metadata (type, ttl, expiresAt), not the secret itself.`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) assertNoSecrets(v, `${path}[${i}]`, depth + 1);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, v] of Object.entries(value)) {
      const keyPath = /^[A-Za-z0-9_.-]{1,64}$/.test(key) ? `${path}.${key}` : `${path}.(key)`;
      if (path.endsWith(".metadata") && isSensitiveKey(key)) {
        throw new ToolError("SECRET_REFUSED", `${keyPath}: metadata keys that name secrets are refused.`);
      }
      assertNoSecrets(v, keyPath, depth + 1);
    }
  }
}

function ok(structured: Record<string, unknown>, text: string): CallToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured };
}

function fail(error: ToolError): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: `${error.code}: ${error.message}` }],
    structuredContent: { error: { code: error.code, message: error.message } },
  };
}

/** Creates an MCP server with its own in-memory ExpiryGraph (one session). */
export function createExpiryGraphServer(options: ExpiryGraphServerOptions = {}): ExpiryGraphServer {
  const clock = options.clock ?? systemClock;
  const limits: Limits = { ...DEFAULT_MCP_LIMITS, ...(options.limits ?? {}) };
  const maxRequestBytes = options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES;
  const graph = new ExpiryGraph({ clock, limits });
  const server = new McpServer(
    { name: SERVER_NAME, version: VERSION },
    {
      instructions:
        "Check resource lifetimes before acting. Register lifetime metadata (never tokens or signed URLs), then validate an operation, workflow or checkpoint. Act on `verdict`: VALID, VIOLATION or UNKNOWN (insufficient information, never safe). Refreshing is the application's job; recommend_refresh only recommends.",
    },
  );

  /** Wraps a handler: size limit, secret refusal, error mapping. */
  const run =
    <A>(handler: (args: A) => CallToolResult) =>
    async (args: A): Promise<CallToolResult> => {
      try {
        const size = JSON.stringify(args ?? {}).length;
        if (size > maxRequestBytes) {
          throw new ToolError("LIMIT_EXCEEDED", `Arguments are ${size} bytes; the limit is ${maxRequestBytes}.`);
        }
        assertNoSecrets(args);
        return handler(args);
      } catch (error) {
        return fail(toToolError(error));
      }
    };

  const requireResource = (id: string) => {
    const resource = graph.getResource(id);
    if (!resource) throw new ToolError("NOT_FOUND", `Resource "${id}" is not registered.`);
    return resource;
  };

  server.registerTool(
    "register_resource",
    {
      title: "Register resource",
      description:
        "Registers a resource's lifetime metadata (type, ttl or expiresAt, dependencies). Never send the token, key or signed URL itself.",
      inputSchema: RegisterResourceInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    run((args) => {
      if (graph.getResource(args.id)) {
        throw new ToolError("INVALID_INPUT", `Resource "${args.id}" is already registered; use update_resource.`);
      }
      const resource = graph.registerResource({ ...args, provenance: { source: "explicit", detail: "mcp" } });
      const summary = resourceSummary(resource, graph.remainingLifetime(resource.id));
      return ok({ registered: summary }, `Registered ${resource.id} (${resource.type}).`);
    }),
  );

  server.registerTool(
    "update_resource",
    {
      title: "Update resource",
      description:
        "Updates lifetime metadata of a registered resource, for example after the application re-issued it.",
      inputSchema: UpdateResourceInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    run((args) => {
      requireResource(args.id);
      // Drop absent fields: an omitted field keeps its current value.
      const patch = Object.fromEntries(Object.entries(args.patch).filter(([, v]) => v !== undefined));
      const resource = graph.updateResource(args.id, patch as Partial<Omit<ResourceInput, "id">>);
      const summary = resourceSummary(resource, graph.remainingLifetime(resource.id));
      return ok({ updated: summary }, `Updated ${resource.id}.`);
    }),
  );

  server.registerTool(
    "list_resources",
    {
      title: "List resources",
      description: "Lists registered resources with their remaining lifetime after dependencies.",
      inputSchema: ListResourcesInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run(() => {
      const resources = graph.listResources().map((r) => resourceSummary(r, graph.remainingLifetime(r.id)));
      return ok(
        { now: formatTimestamp(clock.now()), count: resources.length, resources },
        `${resources.length} resource(s) registered.`,
      );
    }),
  );

  server.registerTool(
    "check_resource",
    {
      title: "Check resource",
      description:
        "Checks one resource's remaining lifetime, optionally against how long it must stay valid (requiredFor or requiredUntil).",
      inputSchema: CheckResourceInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run((args) => {
      requireResource(args.id);
      if (args.requiredFor !== undefined && args.requiredUntil !== undefined) {
        throw new ToolError("INVALID_INPUT", "Give requiredFor or requiredUntil, not both.");
      }
      const now = clock.now();
      const life = graph.remainingLifetime(args.id);
      let required: number | null = null;
      if (args.requiredFor !== undefined) required = parseDuration(args.requiredFor);
      if (args.requiredUntil !== undefined) required = Math.max(0, resolveTimeRef(args.requiredUntil, now) - now);

      let verdict: "VALID" | "VIOLATION" | "UNKNOWN";
      let code = "NONE";
      let recommendation = "NONE";
      let deficitMs: number | null = null;
      if (life.status === "unknown") {
        verdict = "UNKNOWN";
        code = "UNKNOWN_EXPIRY";
        recommendation = "DECLARE_EXPIRY";
      } else if (life.status === "never") {
        verdict = "VALID";
      } else if (life.expired) {
        verdict = "VIOLATION";
        code = "RESOURCE_EXPIRED";
        recommendation = "REFRESH_RESOURCE";
        deficitMs = (required ?? 0) - (life.remainingMs ?? 0);
      } else if (required !== null && (life.remainingMs ?? 0) <= required) {
        // Valid only strictly before expiry: needing it at the expiry instant is a violation.
        verdict = "VIOLATION";
        code = "INSUFFICIENT_LIFETIME";
        recommendation = "REFRESH_RESOURCE";
        deficitMs = required - (life.remainingMs ?? 0);
      } else {
        verdict = "VALID";
      }
      const structured = {
        verdict,
        code,
        resourceId: args.id,
        status: life.status,
        availableLifetimeMs: life.remainingMs,
        requiredLifetimeMs: required,
        deficitMs,
        recommendation,
        effectiveExpiresAt: life.effectiveExpiresAt,
        boundBy: life.boundBy,
        now: formatTimestamp(now),
      };
      const text =
        verdict === "VIOLATION"
          ? `VIOLATION: ${args.id} ${code}${deficitMs !== null ? `, short by ${deficitMs} ms` : ""}. Recommendation: ${recommendation}.`
          : `${verdict}: ${args.id} remaining ${life.remainingMs ?? life.status} ms.`;
      return ok(structured, text);
    }),
  );

  server.registerTool(
    "validate_operation",
    {
      title: "Validate operation",
      description:
        "Validates one planned operation against registered resources. Every required resource must state its consumption semantics.",
      inputSchema: ValidateOperationInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run((args) => {
      const result = graph.validateOperation(args.operation as OperationSpec, {
        ...(args.startAt !== undefined ? { startAt: args.startAt } : {}),
      });
      const structured = validationResult("operation", args.operation.id, result);
      return ok(structured, verdictLine(structured));
    }),
  );

  server.registerTool(
    "validate_workflow",
    {
      title: "Validate workflow",
      description:
        "Validates a planned workflow (sequential, parallel and conditional operations, queues, retries, approvals) against registered resources.",
      inputSchema: ValidateWorkflowInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run((args) => {
      const result = graph.validateWorkflow(args.workflow as WorkflowSpec);
      const structured = validationResult("workflow", args.workflow.id, result);
      return ok(structured, verdictLine(structured));
    }),
  );

  server.registerTool(
    "validate_checkpoint",
    {
      title: "Validate checkpoint",
      description:
        "Before resuming from a checkpoint: checks that every resource it holds is still valid and that remaining operations fit.",
      inputSchema: ValidateCheckpointInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run((args) => {
      for (const id of args.checkpoint.resources) requireResource(id);
      const result = graph.validateCheckpoint({
        id: args.checkpoint.id,
        resources: args.checkpoint.resources,
        ...(args.checkpoint.remaining ? { remaining: args.checkpoint.remaining as OperationSpec[] } : {}),
        ...(args.checkpoint.resumeAt !== undefined ? { resumeAt: args.checkpoint.resumeAt } : {}),
      });
      const structured = validationResult("checkpoint", args.checkpoint.id, result);
      return ok(structured, verdictLine(structured));
    }),
  );

  server.registerTool(
    "recommend_refresh",
    {
      title: "Recommend refresh",
      description:
        "Validates an operation or workflow and lists which resources to refresh or re-issue before running it. Recommends only: it never refreshes or rotates anything.",
      inputSchema: RecommendRefreshInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run((args) => {
      if ((args.operation === undefined) === (args.workflow === undefined)) {
        throw new ToolError("INVALID_INPUT", "Give exactly one of operation or workflow.");
      }
      const result = args.workflow
        ? graph.validateWorkflow(args.workflow as WorkflowSpec)
        : graph.validateOperation(args.operation as OperationSpec, {
            ...(args.startAt !== undefined ? { startAt: args.startAt } : {}),
          });
      const targetId = (args.workflow ?? args.operation)?.id ?? "";
      const v = validationResult(args.workflow ? "workflow" : "operation", targetId, result);
      const byResource = new Map<
        string,
        { resourceId: string; action: string; deficitMs: number | null; rules: string[] }
      >();
      for (const f of v.findings) {
        if (f.verdict !== "VIOLATION" || !f.resourceId) continue;
        // For a dependency-bounded resource, the dependency is what needs refreshing first.
        const targets =
          f.recommendation === "EXTEND_DEPENDENCY_LIFETIME"
            ? f.dependencyPath.slice(1).concat(f.resourceId)
            : [f.resourceId];
        for (const id of targets) {
          const entry = byResource.get(id) ?? {
            resourceId: id,
            action: f.recommendation,
            deficitMs: f.deficitMs,
            rules: [],
          };
          entry.rules.push(f.ruleId);
          if ((f.deficitMs ?? 0) > (entry.deficitMs ?? 0)) entry.deficitMs = f.deficitMs;
          byResource.set(id, entry);
        }
      }
      const recommendations = [...byResource.values()].map((r) => {
        const resource = graph.getResource(r.resourceId);
        return {
          ...r,
          refreshable: resource?.refresh?.refreshable ?? null,
          action: resource?.refresh?.refreshable === false ? "REISSUE_CLOSER_TO_USE" : "REFRESH_RESOURCE",
          reason: r.rules.join(", "),
        };
      });
      const structured = {
        verdict: v.verdict,
        targetId,
        performed: false,
        recommendations,
        unknowns: v.findings
          .filter((f) => f.verdict === "UNKNOWN")
          .map((f) => ({ ruleId: f.ruleId, code: f.code, resourceId: f.resourceId, recommendation: f.recommendation })),
        note: "Nothing was refreshed. Refresh through your application, then call update_resource and validate again.",
      };
      const text =
        recommendations.length === 0
          ? `${v.verdict}: no refresh needed for the modelled lifetimes.`
          : `${v.verdict}: refresh ${recommendations.map((r) => r.resourceId).join(", ")} before running ${targetId}.`;
      return ok(structured, text);
    }),
  );

  server.registerTool(
    "explain_violation",
    {
      title: "Explain violation",
      description: "Explains a rule (EG001-EG010) by id or code: what it detects and how to fix it.",
      inputSchema: ExplainViolationInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run((args) => {
      const info = findRule(args.rule);
      if (!info)
        throw new ToolError(
          "NOT_FOUND",
          `Unknown rule "${safeText(args.rule, 64)}". Rules: ${RULE_CATALOG.map((r) => r.id).join(", ")}.`,
        );
      return ok(
        { ruleId: info.id, code: info.code, title: info.title, description: info.description },
        `${info.id} ${info.code}: ${info.title}. ${info.description}`,
      );
    }),
  );

  return { server, graph };
}
