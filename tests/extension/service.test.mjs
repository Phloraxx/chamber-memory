import { spawn } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sdkSchemas } from "./helpers.mjs";

const HOST_TOKEN = "H".repeat(40);
const ADMIN = "A".repeat(40);
const children = [];
const temps = [];

const freePort = () =>
  new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

async function start({ provisioned = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), "cm-service-"));
  chmodSync(home, 0o700);
  temps.push(home);
  if (provisioned) {
    const dir = join(home, "chamber-memory");
    mkdirSync(dir, { mode: 0o700 });
    const file = join(dir, "extension.json");
    writeFileSync(file, JSON.stringify({ token: ADMIN }), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  const port = await freePort();
  const deadWorkerPort = await freePort();
  const child = spawn(
    process.execPath,
    [join(process.cwd(), "extension/service/main.js")],
    {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        XDG_CONFIG_HOME: home,
        CHAMBER_MEMORY_URL: `http://127.0.0.1:${deadWorkerPort}`,
        OPENCHAMBER_SERVICE_PORT: String(port),
        OPENCHAMBER_SERVICE_TOKEN: HOST_TOKEN,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.push(child);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/health`, {
        headers: { authorization: `Bearer ${HOST_TOKEN}` },
      });
      if (response.ok) return { base, child, home, output: () => output };
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`service did not start: ${output}`);
}

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGTERM");
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("service entry", () => {
  it("requires the host bearer on every route, including /health", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/health`)).status).toBe(401);
    expect(
      (
        await fetch(`${base}/health`, {
          headers: { authorization: "Bearer wrong" },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(`${base}/health`, {
          headers: { authorization: `Bearer ${HOST_TOKEN}` },
        })
      ).status,
    ).toBe(200);
  });

  it("exposes only the fixed proxy routes", async () => {
    const { base } = await start();
    const auth = { authorization: `Bearer ${HOST_TOKEN}` };
    for (const path of [
      "/v1/profile",
      "/v1/recall",
      "/api/../../v1/profile",
      "/whatwg",
    ]) {
      const response = await fetch(`${base}${path}`, { headers: auth });
      expect([404, 401]).toContain(response.status);
    }
    const health = await fetch(`${base}/api/health`, { headers: auth });
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      ready: true,
      provisioned: true,
      worker: "down",
    });
    const project = await fetch(`${base}/api/project?session=ses_1`, {
      headers: auth,
    });
    expect(project.status).toBe(200);
    expect(await project.json()).toEqual({
      project: null,
      reason: "opencode-unavailable",
    });
    const dreams = await fetch(`${base}/api/dreams`, { headers: auth });
    expect(dreams.status).toBe(502);
    expect(await dreams.json()).toEqual({ error: "worker-unavailable" });
    expect(
      JSON.stringify(
        await (await fetch(`${base}/api/health`, { headers: auth })).json(),
      ),
    ).not.toContain(ADMIN);
  });

  it("serves a schema-valid status section when the worker is down", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/status`, {
      headers: { authorization: `Bearer ${HOST_TOKEN}` },
    });
    expect(response.status).toBe(200);
    const view = await response.json();
    const schemas = await sdkSchemas();
    if (schemas) {
      const parsed = schemas.guestStatusViewSchema.safeParse(view);
      expect(
        parsed.success,
        parsed.success ? "" : JSON.stringify(parsed.error.issues),
      ).toBe(true);
    }
    expect(view.rows.find((row) => row.id === "worker").value).toBe("down");
  });

  it("reports missing provisioning without failing readiness", async () => {
    const { base } = await start({ provisioned: false });
    const auth = { authorization: `Bearer ${HOST_TOKEN}` };
    expect((await fetch(`${base}/health`, { headers: auth })).status).toBe(200);
    expect(
      await (await fetch(`${base}/api/health`, { headers: auth })).json(),
    ).toMatchObject({ ready: true, provisioned: false, reason: "missing" });
    const profile = await fetch(`${base}/api/profile`, { headers: auth });
    expect(profile.status).toBe(503);
    expect(await profile.json()).toEqual({
      error: "not-provisioned",
      reason: "missing",
    });
  });

  it("caps oversized bodies and rejects invalid JSON before proxying", async () => {
    const { base } = await start();
    const auth = {
      authorization: `Bearer ${HOST_TOKEN}`,
      "content-type": "application/json",
    };
    const huge = await fetch(`${base}/api/recall`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ text: "x".repeat(70_000) }),
    });
    expect(huge.status).toBe(413);
    const broken = await fetch(`${base}/api/recall`, {
      method: "POST",
      headers: auth,
      body: "{",
    });
    expect(broken.status).toBe(400);
  });
});
