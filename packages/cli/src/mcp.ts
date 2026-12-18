import { fixedClock } from "@expirygraph/core";

/** Thrown when @expirygraph/mcp-server is not installed next to the CLI. */
export class McpUnavailableError extends Error {
  constructor() {
    super("@expirygraph/mcp-server is not installed.");
    this.name = "McpUnavailableError";
  }
}

/**
 * Loads the MCP server package only when `expirygraph mcp` runs, so the MCP
 * SDK and its dependencies are never loaded for other commands, and the CLI
 * works without the server installed (it is an optional peer dependency).
 */
export async function loadMcpServer(): Promise<typeof import("@expirygraph/mcp-server")> {
  try {
    return await import("@expirygraph/mcp-server");
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    if (e.code === "ERR_MODULE_NOT_FOUND" && String(e.message).includes("@expirygraph/mcp-server")) {
      throw new McpUnavailableError();
    }
    throw error;
  }
}

/** Serves the MCP tools over stdio until the client disconnects. */
export async function startMcpServer(options: { readonly now?: number }): Promise<void> {
  const { serveStdio } = await loadMcpServer();
  await serveStdio(options.now !== undefined ? { clock: fixedClock(options.now) } : {});
}
