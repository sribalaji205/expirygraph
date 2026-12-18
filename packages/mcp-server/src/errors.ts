import { ExpiryGraphError, InputValidationError, LimitExceededError, redactText } from "@expirygraph/core";

/** Stable error codes returned to MCP clients (documented in docs/mcp.md). */
export const TOOL_ERROR_CODES = [
  "INVALID_INPUT",
  "SECRET_REFUSED",
  "LIMIT_EXCEEDED",
  "NOT_FOUND",
  "INTERNAL_ERROR",
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

/** An error a tool reports to the client as an `isError` result. */
export class ToolError extends Error {
  readonly code: ToolErrorCode;
  constructor(code: ToolErrorCode, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

/** Redacts secrets and replaces whole URLs, since a host or object path can itself be sensitive. */
export function safeText(text: string, max = 500): string {
  return redactText(text)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"')]+/gi, "[URL]")
    .slice(0, max);
}

/** Maps any thrown value to a client-facing code and message. Never includes input values. */
export function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error;
  if (error instanceof LimitExceededError) return new ToolError("LIMIT_EXCEEDED", safeText(error.message));
  if (error instanceof InputValidationError) {
    const message = safeText(error.message);
    if (/looks like a token, key or signed URL/.test(message)) return new ToolError("SECRET_REFUSED", message);
    if (/not registered|unknown resource|No resource|unregistered/i.test(message))
      return new ToolError("NOT_FOUND", message);
    return new ToolError("INVALID_INPUT", message);
  }
  if (error instanceof ExpiryGraphError) return new ToolError("INVALID_INPUT", safeText(error.message));
  if (error instanceof RangeError) return new ToolError("LIMIT_EXCEEDED", safeText(error.message));
  return new ToolError("INTERNAL_ERROR", "The tool failed unexpectedly.");
}
