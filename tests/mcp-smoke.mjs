// Run after pnpm build; uses a real stdio MCP client and an isolated worker API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MemoryStore } from "../dist/core/store.js";
import { memoryApi } from "../dist/worker/api.js";

const owner = "fixture";
const token = randomUUID();
const store = new MemoryStore(":memory:");
const input = {
  time: "2025-01-01T00:00:00.000Z",
  source: "fixture",
  session: "session-one",
  message: "message-one",
  text: "My violin teacher is Mina.",
};
assert.ok(store.enqueue(owner, input, 0));
const job = store.claim();
assert.ok(job);
assert.equal(
  store.complete(owner, job, input, [], {
    operations: [
      {
        action: "add",
        scope: "personal",
        category: "personal",
        key: "violin.teacher",
        text: input.text,
        quote: input.text,
      },
    ],
  }),
  1,
);
const app = memoryApi(store, [{ owner, token, access: "read" }]);
const worker = await new Promise((done) => {
  const server = serve(
    { fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
    () => done(server),
  );
});
const client = new Client({ name: "memory-smoke", version: "0.1.0" });
const httpClient = new Client({ name: "memory-http-smoke", version: "0.1.0" });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/mcp/main.js")],
      env: {
        CHAMBER_MEMORY_READ_TOKEN: token,
        CHAMBER_MEMORY_URL: `http://127.0.0.1:${worker.address().port}`,
      },
    }),
  );
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    "memory_brief",
    "memory_history",
    "memory_search",
    "memory_status",
  ]);
  const result = await client.callTool({
    name: "memory_search",
    arguments: { text: "violin teacher" },
  });
  assert.equal(result.isError, undefined);
  assert.equal(
    JSON.parse(result.content[0].text).matches[0].evidence[0].message,
    "message-one",
  );
  const denied = await client.callTool({
    name: "memory_search",
    arguments: { text: "violin teacher", project: "forbidden" },
  });
  assert.equal(denied.isError, true);
  console.log(
    "MCP stdio: three read-only tools, evidence returned, unauthorized project denied",
  );
  const url = new URL("/mcp", `http://127.0.0.1:${worker.address().port}`);
  assert.equal((await fetch(url, { method: "POST" })).status, 401);
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal(
    (
      await fetch(url, {
        method: "POST",
        headers: { ...headers, Origin: "https://example.invalid" },
      })
    ).status,
    403,
  );
  await httpClient.connect(
    new StreamableHTTPClientTransport(url, { requestInit: { headers } }),
  );
  assert.deepEqual((await httpClient.listTools()).tools, tools);
  const httpResult = await httpClient.callTool({
    name: "memory_search",
    arguments: { text: "violin teacher" },
  });
  assert.deepEqual(httpResult, result);
  console.log(
    "MCP Streamable HTTP: same tools and evidence, anonymous/browser requests denied",
  );
  if (process.argv.includes("--gateway")) {
    const gateway = spawn(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "host",
        "--entrypoint",
        "python",
        "-i",
        "-e",
        "CHAMBER_FIXTURE_URL",
        "-e",
        "CHAMBER_FIXTURE_TOKEN",
        process.env.CHAMBER_BENCH_GATEWAY_IMAGE ?? "local/mcp-gateway:arm",
        "-",
      ],
      {
        env: {
          ...process.env,
          CHAMBER_FIXTURE_URL: url.toString(),
          CHAMBER_FIXTURE_TOKEN: token,
        },
        stdio: ["pipe", "inherit", "inherit"],
      },
    );
    createReadStream(new URL("./gateway-fixture.py", import.meta.url)).pipe(
      gateway.stdin,
    );
    const result = await new Promise((done, fail) => {
      gateway.once("error", fail);
      gateway.once("close", done);
    });
    assert.equal(result, 0);
  }
} finally {
  await httpClient.close();
  await client.close();
  worker.close();
  store.close();
}
