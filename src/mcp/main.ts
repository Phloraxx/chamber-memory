import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loopbackUrl, memoryClient } from "../core/client.js";
import { id, query } from "../core/contracts.js";

const token = process.env.CHAMBER_MEMORY_READ_TOKEN;
if (!token)
  throw new Error(
    "Set CHAMBER_MEMORY_READ_TOKEN to the worker's read-only token",
  );
const client = memoryClient(
  loopbackUrl(process.env.CHAMBER_MEMORY_URL ?? "http://127.0.0.1:4771"),
  token,
);
const server = new McpServer({ name: "chamber-memory", version: "0.1.0" });
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
};

async function read(path: string, body?: unknown) {
  try {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(await client(path, body, 1500)),
        },
      ],
    };
  } catch {
    return {
      isError: true,
      content: [
        { type: "text" as const, text: "Memory unavailable or access denied." },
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
    description: "Read a fact and its version history with source references.",
    inputSchema: { id: z.uuid(), project: id.optional() },
    annotations,
  },
  ({ id, project }) =>
    read(
      `facts/${id}${project ? `?project=${encodeURIComponent(project)}` : ""}`,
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

await server.connect(new StdioServerTransport());
