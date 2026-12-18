import type { Clock } from "@expirygraph/core";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createExpiryGraphServer, type ExpiryGraphServerOptions } from "./server.js";

/** Largest single JSON-RPC message accepted on stdin. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

export interface StdioOptions extends ExpiryGraphServerOptions {
  readonly clock?: Clock;
  /** Diagnostic sink; defaults to stderr. Never receives request data. */
  readonly log?: (line: string) => void;
}

/**
 * Serves one session over stdin/stdout until the client disconnects. stdout
 * carries only MCP messages; diagnostics go to stderr.
 */
export async function serveStdio(options: StdioOptions = {}): Promise<void> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const { server } = createExpiryGraphServer(options);
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: MAX_MESSAGE_BYTES });
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
  });
  // Only the error class, never its message: messages can quote input.
  transport.onerror = (error) => log(`expirygraph-mcp: transport error (${error.name})`);
  await server.connect(transport);
  log("expirygraph-mcp: ready on stdio");
  process.stdin.once("end", () => {
    void server.close();
  });
  await closed;
}
