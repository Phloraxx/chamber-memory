// Run after pnpm build. Uses the installed binaries with isolated homes and DB.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { MemoryStore } from "../dist/core/store.js";
import { memoryApi } from "../dist/worker/api.js";

const children = [];
const outputs = [];
const scratch = mkdtempSync("/tmp/opencode/chamber-host-check-");
const home = join(scratch, "home");
mkdirSync(join(home, ".config", "chamber-memory"), {
  recursive: true,
  mode: 0o700,
});
const password = randomBytes(24).toString("hex");
const token = randomBytes(24).toString("hex");
const env = {
  HOME: home,
  PATH: process.env.PATH,
  XDG_RUNTIME_DIR: scratch,
  OPENCODE_SERVER_PASSWORD: password,
  OPENCODE_DISABLE_MODELS_FETCH: "true",
  OPENCODE_DISABLE_AUTOUPDATE: "true",
  OPENCODE_DISABLE_FREE_MODELS: "true",
};
const adminFile = join(home, ".config", "chamber-memory", "extension.json");
writeFileSync(adminFile, JSON.stringify({ token }), { mode: 0o600 });
const worker = new MemoryStore(join(scratch, "worker.db"));
const app = memoryApi(worker, [{ owner: "fixture", token, access: "admin" }]);
const http = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 4771 });
const child = (name, args, options) => {
  const process = spawn(name, args, {
    cwd: home,
    env: options,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.unshift(process);
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("data", (data) => {
      outputs.push(
        String(data)
          .replaceAll(password, "[fixture]")
          .replaceAll(token, "[fixture]"),
      );
    });
  }
  return process;
};
async function address() {
  const net = createServer();
  await new Promise((done) => net.listen(0, "127.0.0.1", done));
  const { port } = net.address();
  await new Promise((done) => net.close(done));
  return { port: String(port), base: `http://127.0.0.1:${port}` };
}
async function request(base, path, { method = "GET", body, auth } = {}) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(auth ? { Authorization: auth } : {}),
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
}
async function read(response, status = 200) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}
async function ready(makeRequest) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const response = await makeRequest().catch(() => undefined);
    if (response?.ok) return response;
    await delay(100);
  }
  throw new Error("Isolated host did not become ready");
}
try {
  await new Promise((done, fail) => {
    http.once("listening", done);
    http.once("error", fail);
  });
  const code = await address();
  child(
    process.argv[2] ?? "opencode",
    ["serve", "--hostname", "127.0.0.1", "--port", code.port],
    env,
  );
  const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const ocInfo = await read(
    await ready(() => request(code.base, "/api/info", { auth })),
  );
  const session = (
    await read(
      await request(code.base, "/api/session", {
        method: "POST",
        auth,
        body: {
          location: { directory: home },
          title: "Isolated extension smoke",
        },
      }),
    )
  ).data;
  const chamber = await address();
  child(
    process.env.CHAMBER_BENCH_OPENCHAMBER ?? "openchamber",
    ["serve", "--foreground", "--host", "127.0.0.1", "--port", chamber.port],
    {
      ...env,
      OPENCHAMBER_DATA_DIR: join(scratch, "openchamber"),
      OPENCODE_HOST: code.base,
      OPENCODE_SKIP_START: "true",
    },
  );
  const guest = "/api/guests/chamber-memory";
  await ready(() => request(chamber.base, "/api/guests"));
  const installed = await read(
    await request(chamber.base, "/api/guests", {
      method: "POST",
      body: { path: resolve("extension") },
    }),
    201,
  );
  assert.equal(installed.guest.id, "chamber-memory");
  await read(
    await request(chamber.base, `${guest}/capabilities`, {
      method: "PUT",
      body: { granted: ["service", "opencode"] },
    }),
  );
  const call = async (path, query) => {
    const result = await read(
      await request(chamber.base, `${guest}/service/request`, {
        method: "POST",
        body: { method: "GET", path, query },
      }),
    );
    return {
      ...result,
      body:
        typeof result.body === "string" ? JSON.parse(result.body) : result.body,
    };
  };
  const profile = await call("/api/profile");
  assert.equal(profile.status, 200, JSON.stringify(profile));
  assert.deepEqual(profile.body.profile, []);
  const project = await call("/api/project", { session: session.id });
  assert.equal(project.status, 200, JSON.stringify(project));
  assert.equal(
    project.body.project,
    session.projectID,
    JSON.stringify(project),
  );
  assert.ok((await request(chamber.base, `${guest}/panel/index.html`)).ok);
  console.log(
    `Installed OpenChamber: extension install and grants, service spawn, panel asset, private worker and OpenCode ${ocInfo.version} project resolution passed.`,
  );
} catch (error) {
  console.error(outputs.join("").slice(-6000));
  throw error;
} finally {
  for (const process of children) {
    if (process.exitCode !== null || process.signalCode !== null) continue;
    const exited = new Promise((done) => process.once("exit", done));
    process.kill();
    await Promise.race([exited, delay(2000)]);
    if (process.exitCode === null && process.signalCode === null)
      process.kill("SIGKILL");
    await exited;
  }
  http.close();
  worker.close();
  rmSync(scratch, { recursive: true, force: true });
}
