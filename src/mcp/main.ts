import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loopbackUrl, memoryClient } from "../core/client.js";
import { memoryMcp } from "./tools.js";

const token = process.env.CHAMBER_MEMORY_READ_TOKEN;
if (!token)
  throw new Error(
    "Set CHAMBER_MEMORY_READ_TOKEN to the worker's read-only token",
  );
const client = memoryClient(
  loopbackUrl(process.env.CHAMBER_MEMORY_URL ?? "http://127.0.0.1:4771"),
  token,
);

const server = memoryMcp((path, body) => client(path, body, 1500));
await server.connect(new StdioServerTransport());
