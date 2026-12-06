import { createServer } from "node:http";
import { loopbackUrl } from "../core/client.js";

const host = process.env.CHAMBER_MEMORY_BRIDGE_HOST ?? "172.18.0.1";
const port = Number(process.env.CHAMBER_MEMORY_BRIDGE_PORT ?? 4772);
const upstream = loopbackUrl(
  process.env.CHAMBER_MEMORY_URL ?? "http://127.0.0.1:4771",
);
const target = new URL("/mcp", upstream);

const server = createServer(async (req, res) => {
  if (req.url !== "/mcp") {
    res.writeHead(404).end();
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { Allow: "POST" }).end();
    return;
  }
  if (req.headers.origin) {
    res.writeHead(403).end();
    return;
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length;
    if (bytes > 65_536) {
      res.writeHead(413).end();
      return;
    }
    chunks.push(buf);
  }
  try {
    const headers: Record<string, string> = {
      "content-type":
        typeof req.headers["content-type"] === "string"
          ? req.headers["content-type"]
          : "application/json",
    };
    if (typeof req.headers.authorization === "string") {
      headers.authorization = req.headers.authorization;
    }
    if (typeof req.headers.accept === "string") {
      headers.accept = req.headers.accept;
    }
    const upstreamResponse = await fetch(target, {
      method: "POST",
      headers,
      body: Buffer.concat(chunks),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    const body = Buffer.from(await upstreamResponse.arrayBuffer());
    const contentType = upstreamResponse.headers.get("content-type");
    res.writeHead(upstreamResponse.status, {
      ...(contentType ? { "content-type": contentType } : {}),
      "cache-control": "no-store",
    });
    res.end(body);
  } catch {
    res.writeHead(502).end();
  }
});

server.listen(port, host, () => {
  console.info(`Chamber Memory MCP bridge listening on ${host}:${port}`);
});

const shutdown = () => server.close(() => process.exit(0));
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
