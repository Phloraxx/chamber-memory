import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAdminToken } from "../../extension/service/config.js";
import { createProxy } from "../../extension/service/proxy.js";
import { sdkSchemas } from "./helpers.mjs";

const TOKEN = "T".repeat(40);
const OPENCODE_TOKEN = "O".repeat(40);
const temps = [];

function configFile(token = TOKEN, mode = 0o600, document = undefined) {
  const dir = mkdtempSync(join(tmpdir(), "cm-extension-"));
  chmodSync(dir, 0o700);
  temps.push(dir);
  const file = join(dir, "extension.json");
  writeFileSync(file, document ?? JSON.stringify({ token }), { mode });
  chmodSync(file, mode);
  return { dir, file };
}

async function stub(answer = () => ({ status: 200, body: { ok: true } })) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body;
    try {
      body = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
        : undefined;
    } catch {
      body = undefined;
    }
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      body,
    });
    const result = await answer(req, body);
    res.writeHead(result.status ?? 200, { "content-type": "application/json" });
    res.end(
      typeof result.body === "string"
        ? result.body
        : JSON.stringify(result.body ?? {}),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

afterEach(() => {
  for (const dir of temps.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("admin token provisioning", () => {
  it("accepts a 0600 owner file with exactly one token", () => {
    const { file } = configFile();
    expect(loadAdminToken(file)).toEqual({ ok: true, token: TOKEN });
  });

  it("fails closed on group/world permissions", () => {
    const { file } = configFile(TOKEN, 0o644);
    expect(loadAdminToken(file)).toEqual({ ok: false, reason: "permissions" });
  });

  it("rejects symlinks, extra keys, bad JSON and short tokens", () => {
    const target = configFile();
    const dir = target.dir;
    const link = join(dir, "link.json");
    symlinkSync(target.file, link);
    expect(loadAdminToken(link).reason).toBe("not-regular");

    expect(
      loadAdminToken(
        configFile(
          TOKEN,
          0o600,
          JSON.stringify({ token: TOKEN, url: "http://x" }),
        ).file,
      ).reason,
    ).toBe("invalid-shape");
    expect(loadAdminToken(configFile(TOKEN, 0o600, "{").file).reason).toBe(
      "invalid-json",
    );
    expect(loadAdminToken(configFile("short", 0o600).file).reason).toBe(
      "invalid-token",
    );
    expect(loadAdminToken(join(dir, "absent.json")).reason).toBe("missing");
  });

  it("rejects a file owned by another uid", () => {
    const { file } = configFile();
    const uid = process.getuid?.();
    if (uid === undefined) return;
    expect(loadAdminToken(file, { uid: uid + 1 }).reason).toBe("not-owner");
  });
});

describe("proxy routes", () => {
  it("forwards profile and never returns the token", async () => {
    const upstream = await stub(() => ({
      status: 200,
      body: { profile: [{ id: "1", text: "likes tea" }] },
    }));
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });
    const result = await proxy.handle({ method: "GET", path: "/api/profile" });
    expect(result).toEqual({
      status: 200,
      body: { profile: [{ id: "1", text: "likes tea" }] },
    });
    expect(upstream.requests[0].authorization).toBe(`Bearer ${TOKEN}`);
    expect(upstream.requests[0].url).toBe("/v1/profile");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    await upstream.close();
  });

  it("validates recall input and forwards only known fields", async () => {
    const upstream = await stub(() => ({ status: 200, body: { matches: [] } }));
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });

    const ok = await proxy.handle({
      method: "POST",
      path: "/api/recall",
      body: {
        text: "  favourite drink  ",
        mode: "history",
        limit: 3,
        project: "proj-1",
      },
    });
    expect(ok.status).toBe(200);
    expect(upstream.requests[0].body).toEqual({
      text: "favourite drink",
      mode: "history",
      limit: 3,
      project: "proj-1",
    });

    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/recall",
          body: { text: "x", url: "http://evil" },
        })
      ).body,
    ).toEqual({ error: "invalid-request" });
    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/recall",
          body: { text: "x", mode: "everything" },
        })
      ).body,
    ).toEqual({ error: "invalid-request" });
    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/recall",
          body: { text: "x", limit: 99 },
        })
      ).body,
    ).toEqual({ error: "invalid-request" });
    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/recall",
          body: { text: "x", asOf: "yesterday" },
        })
      ).body,
    ).toEqual({ error: "invalid-request" });
    expect(upstream.requests).toHaveLength(1);
    await upstream.close();
  });

  it("maps fact paths and rejects path tricks", async () => {
    const upstream = await stub(() => ({
      status: 200,
      body: { fact: { id: "f1" }, history: [] },
    }));
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });

    const result = await proxy.handle({
      method: "GET",
      path: "/api/facts/f1",
      query: new URLSearchParams("project=proj-1"),
    });
    expect(result.status).toBe(200);
    expect(upstream.requests[0].url).toBe("/v1/facts/f1?project=proj-1");

    expect(
      (await proxy.handle({ method: "GET", path: "/api/facts/a%2Fb" })).status,
    ).toBe(400);
    expect(
      (await proxy.handle({ method: "GET", path: "/v1/profile" })).status,
    ).toBe(404);
    expect(
      (await proxy.handle({ method: "GET", path: "/api/facts/f1/extra" }))
        .status,
    ).toBe(404);
    await upstream.close();
  });

  it("requires explicit confirmation for forget and maps an admin refusal", async () => {
    const upstream = await stub(() => ({
      status: 403,
      body: { error: "forbidden" },
    }));
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });
    const id = "11111111-1111-4111-8111-111111111111";

    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/forget",
          body: { id },
        })
      ).body,
    ).toEqual({ error: "confirmation-required" });
    expect(upstream.requests).toHaveLength(0);

    const result = await proxy.handle({
      method: "POST",
      path: "/api/forget",
      body: { id, confirm: true, project: "p" },
    });
    expect(result).toEqual({
      status: 502,
      body: { error: "admin-token-rejected" },
    });
    expect(upstream.requests[0].body).toEqual({
      id,
      confirm: true,
      project: "p",
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    await upstream.close();
  });

  it("fixes the opt-out source and rejects caller-supplied sources", async () => {
    const upstream = await stub(() => ({
      status: 200,
      body: { optedOut: true },
    }));
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });

    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/opt-out",
          body: { session: "s1", source: "other" },
        })
      ).body,
    ).toEqual({ error: "invalid-request" });
    expect(upstream.requests).toHaveLength(0);

    const result = await proxy.handle({
      method: "POST",
      path: "/api/opt-out",
      body: { session: "ses_1" },
    });
    expect(result.status).toBe(200);
    expect(upstream.requests[0].body).toEqual({
      source: "opencode",
      session: "ses_1",
    });
    await upstream.close();
  });

  it("does not proxy without a usable token", async () => {
    const upstream = await stub(() => ({ status: 200, body: { profile: [] } }));
    const { file } = configFile(TOKEN, 0o644);
    const proxy = createProxy({ origin: upstream.origin, configPath: file });

    const result = await proxy.handle({ method: "GET", path: "/api/profile" });
    expect(result).toEqual({
      status: 503,
      body: { error: "not-provisioned", reason: "permissions" },
    });
    expect(upstream.requests).toHaveLength(0);

    const health = await proxy.handle({ method: "GET", path: "/api/health" });
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({
      ready: true,
      provisioned: false,
      reason: "permissions",
    });
    expect(JSON.stringify(health)).not.toContain(TOKEN);
    await upstream.close();
  });

  it("maps timeouts and oversized answers to worker-unavailable", async () => {
    const slow = await stub(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      return { status: 200, body: { profile: [] } };
    });
    const { file } = configFile();
    const timed = createProxy({
      origin: slow.origin,
      configPath: file,
      timeoutMs: 30,
    });
    expect(await timed.handle({ method: "GET", path: "/api/profile" })).toEqual(
      { status: 502, body: { error: "worker-unavailable" } },
    );
    await slow.close();

    const big = await stub(() => ({
      status: 200,
      body: { profile: [{ text: "x".repeat(100) }] },
    }));
    const limited = createProxy({
      origin: big.origin,
      configPath: file,
      maxBytes: 32,
    });
    expect(
      await limited.handle({ method: "GET", path: "/api/profile" }),
    ).toEqual({ status: 502, body: { error: "worker-unavailable" } });
    await big.close();
  });
});

describe("status section", () => {
  it("builds a schema-valid view with queue and profile counts", async () => {
    const upstream = await stub((req) => {
      if (req.url === "/v1/status") {
        return {
          status: 200,
          body: {
            jobs: [
              { kind: "learn", status: "pending", error: null, count: 3 },
              { kind: "learn", status: "failed", error: "provider", count: 1 },
            ],
          },
        };
      }
      return { status: 200, body: { profile: [{ id: "1" }, { id: "2" }] } };
    });
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });
    const result = await proxy.handle({ method: "GET", path: "/status" });

    const schemas = await sdkSchemas();
    if (schemas) {
      const parsed = schemas.guestStatusViewSchema.safeParse(result.body);
      expect(
        parsed.success,
        parsed.success ? "" : JSON.stringify(parsed.error.issues),
      ).toBe(true);
    }
    const queue = result.body.rows.find((row) => row.id === "queue");
    expect(queue.value).toBe("3 pending");
    expect(queue.badge).toEqual({ label: "1 failed", tone: "error" });
    const profile = result.body.rows.find((row) => row.id === "profile");
    expect(profile.value).toBe("2 facts");
    await upstream.close();
  });

  it("stays schema-valid when unprovisioned or down", async () => {
    const { file } = configFile(TOKEN, 0o644);
    const upstream = await stub(() => ({ status: 200, body: { profile: [] } }));
    const proxy = createProxy({ origin: upstream.origin, configPath: file });
    const unprovisioned = await proxy.handle({
      method: "GET",
      path: "/status",
    });
    const schemas = await sdkSchemas();
    if (schemas) {
      expect(
        schemas.guestStatusViewSchema.safeParse(unprovisioned.body).success,
      ).toBe(true);
    }
    expect(unprovisioned.body.rows.some((row) => row.id === "provision")).toBe(
      true,
    );
    await upstream.close();

    const down = createProxy({
      origin: "http://127.0.0.1:1",
      configPath: configFile().file,
    });
    const view = await down.handle({ method: "GET", path: "/status" });
    if (schemas)
      expect(schemas.guestStatusViewSchema.safeParse(view.body).success).toBe(
        true,
      );
    expect(view.body.rows.find((row) => row.id === "worker").value).toBe(
      "down",
    );
  });

  it("warns in the status view when the worker rejects the token", async () => {
    const upstream = await stub((req) =>
      req.url === "/health"
        ? { status: 200, body: { ready: true } }
        : { status: 403, body: { error: "forbidden" } },
    );
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });
    const view = await proxy.handle({ method: "GET", path: "/status" });
    expect(view.body.rows.some((row) => row.id === "worker-error")).toBe(true);
    expect(view.body.rows.find((row) => row.id === "worker").value).toBe(
      "unknown",
    );
    const schemas = await sdkSchemas();
    if (schemas)
      expect(schemas.guestStatusViewSchema.safeParse(view.body).success).toBe(
        true,
      );
    await upstream.close();
  });

  it("accepts a refresh control activation and rejects unknown ids", async () => {
    const upstream = await stub(() => ({ status: 200, body: { profile: [] } }));
    const { file } = configFile();
    const proxy = createProxy({ origin: upstream.origin, configPath: file });
    expect(
      await proxy.handle({
        method: "POST",
        path: "/status",
        body: { id: "refresh" },
      }),
    ).toEqual({ status: 200, body: { ok: true } });
    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/status",
          body: { id: "forget" },
        })
      ).status,
    ).toBe(400);
    await upstream.close();
  });
});

describe("project resolution", () => {
  it("reads the real OpenCode project id for a session", async () => {
    const worker = await stub(() => ({ status: 200, body: {} }));
    const opencode = await stub(() => ({
      status: 200,
      body: { data: { id: "ses_1", projectID: "oc_project_9" } },
    }));
    const { file } = configFile();
    const proxy = createProxy({
      origin: worker.origin,
      configPath: file,
      opencodeUrl: opencode.origin,
      opencodeToken: OPENCODE_TOKEN,
    });
    const result = await proxy.handle({
      method: "GET",
      path: "/api/project",
      query: new URLSearchParams("session=ses_1"),
    });
    expect(result).toEqual({
      status: 200,
      body: { project: "oc_project_9", source: "opencode-session" },
    });
    expect(result.body.project.startsWith("path_")).toBe(false);
    expect(opencode.requests[0].url).toBe("/api/session/ses_1");
    expect(opencode.requests[0].authorization).toBe(`Bearer ${OPENCODE_TOKEN}`);
    expect(JSON.stringify(result)).not.toContain(OPENCODE_TOKEN);
    await worker.close();
    await opencode.close();
  });

  it("falls back explicitly when the role or session is unavailable", async () => {
    const worker = await stub(() => ({ status: 200, body: {} }));
    const { file } = configFile();
    const none = createProxy({
      origin: worker.origin,
      configPath: file,
      opencodeUrl: "",
      opencodeToken: "",
    });
    expect(
      (
        await none.handle({
          method: "GET",
          path: "/api/project",
          query: new URLSearchParams("session=ses_1"),
        })
      ).body,
    ).toEqual({ project: null, reason: "opencode-unavailable" });

    const opencode = await stub(() => ({ status: 404, body: {} }));
    const missing = createProxy({
      origin: worker.origin,
      configPath: file,
      opencodeUrl: opencode.origin,
      opencodeToken: OPENCODE_TOKEN,
    });
    expect(
      (
        await missing.handle({
          method: "GET",
          path: "/api/project",
          query: new URLSearchParams("session=ses_missing"),
        })
      ).body,
    ).toEqual({ project: null, reason: "opencode-unavailable" });
    expect(
      (
        await missing.handle({
          method: "GET",
          path: "/api/project",
          query: new URLSearchParams("session="),
        })
      ).status,
    ).toBe(400);
    await worker.close();
    await opencode.close();
  });
});

describe("dreaming", () => {
  it("reads enablement and reviews, and queues a dream", async () => {
    const worker = await stub((req) => {
      if (req.method === "GET") {
        return {
          status: 200,
          body: {
            enabled: true,
            reviews: [
              {
                id: "r1",
                first: "11111111-1111-4111-8111-111111111111",
                second: "22222222-2222-4222-8222-222222222222",
                kind: "conflict",
                recordedAt: "2026-11-20T10:00:00.000Z",
              },
            ],
          },
        };
      }
      return { status: 202, body: { queued: true } };
    });
    const { file } = configFile();
    const proxy = createProxy({ origin: worker.origin, configPath: file });

    const view = await proxy.handle({
      method: "GET",
      path: "/api/dreams",
      query: new URLSearchParams("project=oc_demo"),
    });
    expect(view.status).toBe(200);
    expect(view.body.enabled).toBe(true);
    expect(view.body.reviews).toHaveLength(1);
    expect(worker.requests[0].url).toBe("/v1/dreams?project=oc_demo");

    const queued = await proxy.handle({ method: "POST", path: "/api/dreams" });
    expect(queued).toEqual({ status: 202, body: { queued: true } });
    expect(worker.requests[1].method).toBe("POST");
    expect(worker.requests[1].body).toBeUndefined();

    const empty = await proxy.handle({
      method: "POST",
      path: "/api/dreams",
      body: {},
    });
    expect(empty.status).toBe(202);
    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/dreams",
          body: { project: "x" },
        })
      ).status,
    ).toBe(400);
    expect(worker.requests).toHaveLength(3);
    await worker.close();
  });

  it("surfaces a disabled worker without leaking its body", async () => {
    const worker = await stub(() => ({
      status: 409,
      body: { error: "dreaming-disabled" },
    }));
    const { file } = configFile();
    const proxy = createProxy({ origin: worker.origin, configPath: file });
    const result = await proxy.handle({ method: "POST", path: "/api/dreams" });
    expect(result).toEqual({
      status: 409,
      body: { error: "dreaming-disabled" },
    });
    await worker.close();
  });
});

describe("correction", () => {
  const id = "11111111-1111-4111-8111-111111111111";

  it("requires confirmation and forwards the exact fields", async () => {
    const worker = await stub(() => ({
      status: 200,
      body: { fact: { id, text: "corrected" } },
    }));
    const { file } = configFile();
    const proxy = createProxy({ origin: worker.origin, configPath: file });

    expect(
      (
        await proxy.handle({
          method: "POST",
          path: "/api/correct",
          body: { id, text: "corrected" },
        })
      ).body,
    ).toEqual({ error: "confirmation-required" });
    expect(worker.requests).toHaveLength(0);

    const result = await proxy.handle({
      method: "POST",
      path: "/api/correct",
      body: {
        id,
        project: "oc_demo",
        text: "  corrected  ",
        eventDate: "2026-11-02",
        confirm: true,
      },
    });
    expect(result.status).toBe(200);
    expect(result.body.fact).toEqual({ id, text: "corrected" });
    expect(worker.requests[0].body).toEqual({
      id,
      text: "corrected",
      confirm: true,
      project: "oc_demo",
      eventDate: "2026-11-02",
    });
    await worker.close();
  });

  it("maps stale, invalid and confirmation failures", async () => {
    const stale = await stub(() => ({ status: 409, body: { error: "stale" } }));
    const { file } = configFile();
    const proxy = createProxy({ origin: stale.origin, configPath: file });
    expect(
      await proxy.handle({
        method: "POST",
        path: "/api/correct",
        body: { id, text: "valid text", confirm: true },
      }),
    ).toEqual({ status: 409, body: { error: "stale" } });

    const invalid = await stub(() => ({ status: 400, body: {} }));
    const again = createProxy({ origin: invalid.origin, configPath: file });
    expect(
      (
        await again.handle({
          method: "POST",
          path: "/api/correct",
          body: { id, text: "valid text", confirm: true },
        })
      ).body,
    ).toEqual({ error: "invalid-request" });

    for (const body of [
      { id: "not-a-uuid", text: "x", confirm: true },
      { id, text: "tiny", confirm: true },
      { id, text: "x", confirm: true, eventDate: "2026-02-30" },
      { id, text: "x", confirm: true, extra: "no" },
      { id, text: "x", confirm: false },
    ]) {
      expect(
        (
          await proxy.handle({
            method: "POST",
            path: "/api/correct",
            body,
          })
        ).status,
      ).toBe(400);
    }
    await stale.close();
    await invalid.close();
  });
});
