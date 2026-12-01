import { configPath as defaultConfigPath, loadAdminToken } from "./config.js";
import { statusView } from "./status.js";

/** The supervised worker is always here. No URL ever comes from config or the panel. */
export const WORKER_ORIGIN = "http://127.0.0.1:4771";
const MAX_BODY_BYTES = 262_144;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MODES = new Set(["current", "history", "upcoming"]);

const calendarDay = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
};

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const idValue = (value) => {
  if (typeof value !== "string" || value.length < 1 || value.length > 200)
    return false;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (
      code < 0x20 ||
      character === "/" ||
      character === "\\" ||
      character === "?" ||
      character === "#"
    ) {
      return false;
    }
  }
  return true;
};
const trimmed = (value, max) =>
  typeof value === "string" &&
  value.trim().length >= 1 &&
  value.trim().length <= max;
const correctionText = (value) =>
  typeof value === "string" &&
  value.trim().length >= 5 &&
  value.trim().length <= 500;
const onlyKeys = (value, keys) =>
  Object.keys(value).every((key) => keys.includes(key));
const bad = (error, status = 400) => ({ status, body: { error } });

function loopback(origin) {
  const url = new URL(origin);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Worker origin must be a bare http://127.0.0.1[:port] address",
    );
  }
  return url.origin;
}

/**
 * Pure, testable proxy. It knows ten fixed routes; it never accepts a path,
 * host or method from the caller beyond those routes, and the admin token it
 * holds is only ever placed in the upstream Authorization header.
 */
export function createProxy(options = {}) {
  const origin = loopback(options.origin ?? WORKER_ORIGIN);
  const configPath = options.configPath ?? defaultConfigPath();
  const timeoutMs = options.timeoutMs ?? 2_500;
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const opencodeToken =
    options.opencodeToken ?? process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
  const opencodeUrl =
    options.opencodeUrl ?? process.env.OPENCHAMBER_OPENCODE_URL ?? "";
  let opencodeBase = null;
  if (opencodeUrl) {
    try {
      opencodeBase = loopback(opencodeUrl);
    } catch {
      opencodeBase = null;
    }
  }

  const workerUp = async (timeout = Math.min(1_000, timeoutMs)) => {
    try {
      const response = await fetchImpl(new URL("/health", origin), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
      return response.ok;
    } catch {
      return false;
    }
  };

  const call = async (method, path, token, body) => {
    let response;
    try {
      response = await fetchImpl(new URL(path, origin), {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { status: 502, body: { error: "worker-unavailable" } };
    }
    const buffer = await response.arrayBuffer().catch(() => null);
    if (!buffer || buffer.byteLength > maxBytes) {
      return { status: 502, body: { error: "worker-unavailable" } };
    }
    let parsed;
    try {
      parsed = JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      return { status: 502, body: { error: "worker-unavailable" } };
    }
    if (response.status === 200 || response.status === 202) {
      if (isObject(parsed)) return { status: response.status, body: parsed };
      return { status: 502, body: { error: "worker-unavailable" } };
    }
    if (response.status === 400) return bad("invalid-request");
    if (response.status === 404) return bad("not-found", 404);
    if (response.status === 409) return bad("conflict", 409);
    if (response.status === 401 || response.status === 403)
      return bad("admin-token-rejected", 502);
    return { status: 502, body: { error: "worker-unavailable" } };
  };

  /**
   * The OpenCode project id for the open session. OpenChamber's own project ids
   * are `path_<base64url>`, which is not the namespace the worker stores, so this
   * reads the real id from the read-only OpenCode role that the manifest asks for.
   * Without that role the panel falls back to personal scope explicitly.
   */
  const resolveProject = async (session) => {
    if (!opencodeBase || !opencodeToken) {
      return { project: null, reason: "opencode-unavailable" };
    }
    let response;
    try {
      response = await fetchImpl(
        new URL(`/api/session/${encodeURIComponent(session)}`, opencodeBase),
        {
          method: "GET",
          headers: {
            authorization: `Bearer ${opencodeToken}`,
            accept: "application/json",
          },
          redirect: "error",
          signal: AbortSignal.timeout(Math.min(1_500, timeoutMs)),
        },
      );
    } catch {
      return { project: null, reason: "opencode-unavailable" };
    }
    if (!response.ok) return { project: null, reason: "opencode-unavailable" };
    const buffer = await response.arrayBuffer().catch(() => null);
    if (!buffer || buffer.byteLength > maxBytes) {
      return { project: null, reason: "opencode-unavailable" };
    }
    let parsed;
    try {
      parsed = JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      return { project: null, reason: "opencode-unavailable" };
    }
    const record = isObject(parsed?.data) ? parsed.data : parsed;
    const project = record?.projectID;
    if (typeof project !== "string" || !idValue(project)) {
      return { project: null, reason: "no-project" };
    }
    return { project, source: "opencode-session" };
  };

  async function statusSection() {
    const provision = loadAdminToken(configPath);
    const up = await workerUp();
    if (!provision.ok || !up) {
      return {
        status: 200,
        body: statusView({
          provision,
          health: up ? "up" : "down",
          queue: [],
          profileCount: null,
        }),
      };
    }
    try {
      const [queue, profile] = await Promise.all([
        call("GET", "/v1/status", provision.token),
        call("GET", "/v1/profile", provision.token),
      ]);
      if (queue.status !== 200 || profile.status !== 200)
        throw new Error("unreadable");
      const profileCount = Array.isArray(profile.body.profile)
        ? profile.body.profile.length
        : 0;
      return {
        status: 200,
        body: statusView({
          provision,
          health: "up",
          queue: queue.body.jobs,
          profileCount,
        }),
      };
    } catch {
      // Health was up but the worker refused the token or answered garbage.
      const view = statusView({
        provision,
        health: "unknown",
        queue: [],
        profileCount: null,
      });
      view.rows.splice(1, 0, {
        kind: "note",
        id: "worker-error",
        text: "The worker refused the admin token or returned an unreadable answer.",
        tone: "warning",
      });
      return { status: 200, body: { ...view, rows: view.rows.slice(0, 16) } };
    }
  }

  async function provisioned() {
    const provision = loadAdminToken(configPath);
    if (!provision.ok) {
      return {
        provision,
        error: {
          status: 503,
          body: { error: "not-provisioned", reason: provision.reason },
        },
      };
    }
    return { provision };
  }

  async function handle({ method, path, query, body }) {
    const provision = await provisioned();

    if (path === "/api/health") {
      if (method !== "GET") return bad("method-not-allowed", 405);
      const up = await workerUp();
      return {
        status: 200,
        body: {
          ready: true,
          provisioned: provision.provision.ok,
          ...(provision.provision.ok
            ? {}
            : { reason: provision.provision.reason }),
          worker: up ? "up" : "down",
        },
      };
    }

    if (path === "/status") {
      if (method === "GET") return statusSection();
      if (method === "POST") {
        if (!isObject(body) || body.id !== "refresh")
          return bad("invalid-request");
        return { status: 200, body: { ok: true } };
      }
      return bad("method-not-allowed", 405);
    }

    if (path === "/api/project") {
      if (method !== "GET") return bad("method-not-allowed", 405);
      const session = query?.get?.("session") ?? undefined;
      if (!idValue(session)) return bad("invalid-request");
      return { status: 200, body: await resolveProject(session) };
    }

    if (!provision.provision.ok) return provision.error;
    const token = provision.provision.token;

    if (path === "/api/dreams") {
      if (method === "GET") {
        const project = query?.get?.("project") ?? undefined;
        if (project !== undefined && !idValue(project))
          return bad("invalid-request");
        return call(
          "GET",
          `/v1/dreams${project ? `?project=${encodeURIComponent(project)}` : ""}`,
          token,
        );
      }
      if (method === "POST") {
        if (
          body !== undefined &&
          (!isObject(body) || Object.keys(body).length > 0)
        ) {
          return bad("invalid-request");
        }
        const result = await call("POST", "/v1/dreams", token);
        return result.status === 409
          ? { status: 409, body: { error: "dreaming-disabled" } }
          : result;
      }
      return bad("method-not-allowed", 405);
    }

    if (path === "/api/correct") {
      if (method !== "POST") return bad("method-not-allowed", 405);
      if (
        !isObject(body) ||
        !onlyKeys(body, ["id", "project", "text", "eventDate", "confirm"])
      ) {
        return bad("invalid-request");
      }
      if (typeof body.id !== "string" || !UUID.test(body.id))
        return bad("invalid-request");
      if (body.confirm !== true) return bad("confirmation-required");
      if (!correctionText(body.text)) return bad("invalid-request");
      if (body.project !== undefined && !idValue(body.project))
        return bad("invalid-request");
      if (
        body.eventDate !== undefined &&
        (typeof body.eventDate !== "string" || !calendarDay(body.eventDate))
      ) {
        return bad("invalid-request");
      }
      const result = await call("POST", "/v1/correct", token, {
        id: body.id,
        text: body.text.trim(),
        confirm: true,
        ...(body.project === undefined ? {} : { project: body.project }),
        ...(body.eventDate === undefined ? {} : { eventDate: body.eventDate }),
      });
      return result.status === 409
        ? { status: 409, body: { error: "stale" } }
        : result;
    }

    if (path === "/api/profile") {
      if (method !== "GET") return bad("method-not-allowed", 405);
      return call("GET", "/v1/profile", token);
    }

    if (path === "/api/status") {
      if (method !== "GET") return bad("method-not-allowed", 405);
      return call("GET", "/v1/status", token);
    }

    if (path === "/api/recall") {
      if (method !== "POST") return bad("method-not-allowed", 405);
      if (
        !isObject(body) ||
        !onlyKeys(body, ["text", "mode", "asOf", "limit", "project"])
      ) {
        return bad("invalid-request");
      }
      if (!trimmed(body.text, 2_000)) return bad("invalid-request");
      if (body.mode !== undefined && !MODES.has(body.mode))
        return bad("invalid-request");
      if (
        body.asOf !== undefined &&
        (typeof body.asOf !== "string" || !INSTANT.test(body.asOf))
      ) {
        return bad("invalid-request");
      }
      if (
        body.limit !== undefined &&
        (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > 15)
      ) {
        return bad("invalid-request");
      }
      if (body.project !== undefined && !idValue(body.project))
        return bad("invalid-request");
      return call("POST", "/v1/recall", token, {
        text: body.text.trim(),
        mode: body.mode ?? "current",
        limit: body.limit ?? 5,
        ...(body.asOf === undefined ? {} : { asOf: body.asOf }),
        ...(body.project === undefined ? {} : { project: body.project }),
      });
    }

    const factPath = /^\/api\/facts\/([^/]+)$/.exec(path);
    if (factPath) {
      if (method !== "GET") return bad("method-not-allowed", 405);
      let id;
      try {
        id = decodeURIComponent(factPath[1]);
      } catch {
        return bad("invalid-request");
      }
      if (!idValue(id)) return bad("invalid-request");
      const project = query?.get?.("project") ?? undefined;
      if (project !== undefined && !idValue(project))
        return bad("invalid-request");
      return call(
        "GET",
        `/v1/facts/${encodeURIComponent(id)}${project ? `?project=${encodeURIComponent(project)}` : ""}`,
        token,
      );
    }

    if (path === "/api/forget") {
      if (method !== "POST") return bad("method-not-allowed", 405);
      if (!isObject(body) || !onlyKeys(body, ["id", "project", "confirm"]))
        return bad("invalid-request");
      if (typeof body.id !== "string" || !UUID.test(body.id))
        return bad("invalid-request");
      if (body.confirm !== true) return bad("confirmation-required");
      if (body.project !== undefined && !idValue(body.project))
        return bad("invalid-request");
      return call("POST", "/v1/forget", token, {
        id: body.id,
        confirm: true,
        ...(body.project === undefined ? {} : { project: body.project }),
      });
    }

    if (path === "/api/opt-out") {
      if (method !== "POST") return bad("method-not-allowed", 405);
      if (!isObject(body) || !onlyKeys(body, ["session"]))
        return bad("invalid-request");
      if (!idValue(body.session)) return bad("invalid-request");
      // Source is fixed: this extension only ever opts out OpenCode sessions.
      return call("POST", "/v1/opt-out", token, {
        source: "opencode",
        session: body.session,
      });
    }

    return bad("not-found", 404);
  }

  return { handle, origin, workerUp };
}
