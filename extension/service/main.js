import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createProxy } from "./proxy.js";

/**
 * Tiny service for OpenChamber 2.8.0.
 *
 * The host spawns this file on demand, bound to an ephemeral loopback port and
 * a per-spawn bearer token. It is a stateless proxy in front of the separately
 * supervised memory worker on 127.0.0.1:4771. It never starts a worker, never
 * reads a URL from config, and never returns the admin token.
 */

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const hostToken = process.env.OPENCHAMBER_SERVICE_TOKEN;
if (!Number.isInteger(port) || port < 1 || port > 65_535 || !hostToken) {
  console.error(
    "Chamber Memory needs OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN",
  );
  process.exit(2);
}

const expected = createHash("sha256").update(hostToken).digest();
const authorized = (header) => {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  if (!match) return false;
  const incoming = createHash("sha256").update(match[1]).digest();
  return timingSafeEqual(incoming, expected);
};

const workerOrigin = process.env.CHAMBER_MEMORY_URL?.trim();
const proxy = createProxy(workerOrigin ? { origin: workerOrigin } : {});
const MAX_BODY = 64_000;

const reply = (res, status, body) => {
  if (res.headersSent) return;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
};

const readJson = (req) =>
  new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_BODY) {
      reject(new Error("too-large"));
      return;
    }
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("too-large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid-json"));
      }
    });
    req.on("error", reject);
  });

const server = createServer(async (req, res) => {
  try {
    if (!authorized(req.headers.authorization)) {
      reply(res, 401, { error: "unauthorized" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/health") {
      reply(res, 200, { ready: true });
      return;
    }

    let body;
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      body = await readJson(req);
    } else if (method !== "GET") {
      reply(res, 405, { error: "method-not-allowed" });
      return;
    }

    const result = await proxy.handle({
      method,
      path,
      query: url.searchParams,
      body,
    });
    reply(res, result.status, result.body);
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "too-large") reply(res, 413, { error: "too-large" });
    else if (code === "invalid-json")
      reply(res, 400, { error: "invalid-json" });
    else reply(res, 500, { error: "internal" });
  }
});

server.requestTimeout = 10_000;
server.headersTimeout = 5_000;
server.keepAliveTimeout = 5_000;
server.listen(port, "127.0.0.1", () => {
  console.info(`Chamber Memory proxy ready on 127.0.0.1:${port}`);
});

const stop = () => {
  server.close(() => process.exit(0));
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
