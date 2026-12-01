import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { id, query } from "../core/contracts.js";

const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
};

export function memoryMcp(
  request: (path: string, body?: unknown) => Promise<unknown>,
) {
  const server = new McpServer({ name: "chamber-memory", version: "0.1.0" });
  async function read(path: string, body?: unknown) {
    try {
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(await request(path, body)),
          },
        ],
      };
    } catch {
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: "Memory unavailable or access denied.",
          },
        ],
      };
    }
  }
  server.registerTool(
    "memory_search",
    {
      description:
        "Search current or historical evidence-backed personal memory. Empty matches mean no supporting evidence.",
      inputSchema: query.omit({ session: true }).shape,
      annotations,
    },
    (input) => read("recall", input),
  );
  server.registerTool(
    "memory_history",
    {
      description:
        "Read a fact and its version history with source references.",
      inputSchema: { id: z.uuid(), project: id.optional() },
      annotations,
    },
    ({ id: fact, project }) =>
      read(
        `facts/${fact}${project ? `?project=${encodeURIComponent(project)}` : ""}`,
      ),
  );
  server.registerTool(
    "memory_status",
    {
      description: "Check counts and error classes for the memory queue.",
      annotations,
    },
    () => read("status"),
  );
  return server;
}
