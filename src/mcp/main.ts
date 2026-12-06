import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loopbackUrl, memoryClient } from "../core/client.js";
import { memoryMcp } from "./tools.js";

const mcpToken = process.env.CHAMBER_MEMORY_MCP_TOKEN;
const token = mcpToken ?? process.env.CHAMBER_MEMORY_READ_TOKEN;
if (!token)
  throw new Error(
    "Set CHAMBER_MEMORY_MCP_TOKEN (read/write) or CHAMBER_MEMORY_READ_TOKEN (read-only)",
  );
const client = memoryClient(
  loopbackUrl(process.env.CHAMBER_MEMORY_URL ?? "http://127.0.0.1:4771"),
  token,
);

const server = memoryMcp((path, body) => client(path, body, 1500), {
  writable: Boolean(mcpToken),
});
await server.connect(new StdioServerTransport());
