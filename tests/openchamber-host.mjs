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
const incumbent = process.env.CHAMBER_BENCH_INCUMBENT;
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
if (incumbent) {
  mkdirSync(join(home, ".config", "opencode"), { mode: 0o700 });
  writeFileSync(
    join(home, ".config", "opencode", "opencode.json"),
    JSON.stringify({
      plugins: [resolve(incumbent)],
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(home, ".config", "chamber-memory", "opencode.json"),
    JSON.stringify({ token }),
    { mode: 0o600 },
  );
}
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
async function request(
  base,
  path,
  { method = "GET", body, auth, directory } = {},
) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(auth ? { Authorization: auth } : {}),
      ...(directory ? { "x-opencode-directory": directory } : {}),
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
  if (incumbent) {
    let lastPlugins;
    const openLocation = async (directory) => {
      await read(
        await request(code.base, "/api/session", {
          method: "POST",
          auth,
          directory,
          body: { location: { directory }, title: "Isolated plugin check" },
        }),
      );
    };
    const loadPlugins = async (directory) => {
      const query = new URLSearchParams({ "location[directory]": directory });
      const info = await read(
        await request(code.base, `/api/plugin?${query}`, { auth, directory }),
      );
      lastPlugins = info.data
        .filter(({ id }) => !id.startsWith("opencode."))
        .map(({ id, state }) => ({ id, ...state }));
      return info.data
        .filter(({ state }) => state.status === "active")
        .map(({ id }) => id);
    };
    let global = [];
    await openLocation(home);
    const startup = Date.now() + 7_000;
    while (Date.now() < startup) {
      global = await loadPlugins(home);
      if (global.some((id) => /magic.context/iu.test(id))) break;
      await delay(150);
    }
    const magicContext = global.find((id) => /magic.context/iu.test(id));
    assert.ok(
      magicContext,
      `Magic Context inactive: ${JSON.stringify(lastPlugins)}`,
    );
    assert.ok(!global.includes("chamber-memory"));
    const pilot = join(scratch, "pilot");
    mkdirSync(pilot);
    const localConfig = join(pilot, "opencode.json");
    writeFileSync(
      localConfig,
      JSON.stringify({
        plugins: [
          { package: resolve("."), options: { capture: false, recall: false } },
        ],
      }),
      { mode: 0o600 },
    );
    await openLocation(pilot);
    let local = [];
    const activating = Date.now() + 7_000;
    while (Date.now() < activating) {
      local = await loadPlugins(pilot);
      if (local.includes(magicContext) && local.includes("chamber-memory"))
        break;
      await delay(150);
    }
    assert.ok(
      local.includes(magicContext) && local.includes("chamber-memory"),
      JSON.stringify(lastPlugins),
    );
    assert.ok(!(await loadPlugins(home)).includes("chamber-memory"));
    rmSync(localConfig);
    let removed = false;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!(await loadPlugins(pilot)).includes("chamber-memory")) {
        removed = true;
        break;
      }
      await delay(150);
    }
    console.log(
      `Isolated running OpenCode: Magic Context and Chamber Memory active together in a new pilot location. Automatic removal within 5 seconds: ${removed}.`,
    );
  }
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
