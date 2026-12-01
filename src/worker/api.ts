import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  archiveCandidate,
  day,
  id,
  type Query,
  query,
  turn,
} from "../core/contracts.js";
import type { Memory, MemoryStore } from "../core/store.js";
import { memoryMcp } from "../mcp/tools.js";
import { uniqueMatches } from "./embedding.js";

type Grant = {
  token: string;
  owner: string;
  access: "host" | "admin" | "read";
  project?: string;
};
const hash = (value: string) => createHash("sha256").update(value).digest();
const reference = z.strictObject({ project: id.optional() });
const sessionRef = z.strictObject({ source: id, session: id });

export function memoryApi(
  store: MemoryStore,
  grants: Grant[],
  quietMs?: number,
  options?: {
    dreams?: boolean;
    recall?: (owner: string, request: Query) => Promise<Memory[]>;
  },
) {
  const app = new Hono<{ Variables: { grant: Grant } }>();
  const credentials = grants.map((grant) => ({
    grant,
    digest: hash(`Bearer ${grant.token}`),
  }));
  app.onError(() => new Response(null, { status: 500 }));
  app.get("/health", (c) => c.json({ ready: true }));
  app.use("/v1/*", async (c, next) => {
    if (c.req.header("origin"))
      return c.json({ error: "browser-direct-access-denied" }, 403);
    const incoming = hash(c.req.header("authorization") ?? "");
    const credential = credentials.find(({ digest }) =>
      timingSafeEqual(digest, incoming),
    );
    if (!credential) return c.json({ error: "unauthorized" }, 401);
    c.set("grant", credential.grant);
    c.header("Cache-Control", "no-store");
    return next();
  });
  app.use("/v1/*", bodyLimit({ maxSize: 64_000 }));
  const readers = credentials.filter(({ grant }) => grant.access === "read");
  if (readers.length) {
    app.use("/mcp", async (c, next) => {
      if (c.req.header("origin")) return c.body(null, 403);
      const incoming = hash(c.req.header("authorization") ?? "");
      if (!readers.some(({ digest }) => timingSafeEqual(digest, incoming)))
        return c.body(null, 401);
      c.header("Cache-Control", "no-store");
      return next();
    });
    app.use("/mcp", bodyLimit({ maxSize: 64_000 }));
    app.all("/mcp", async (c) => {
      if (c.req.method !== "POST") return c.body(null, 405, { Allow: "POST" });
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      const mcp = memoryMcp(async (path, body) => {
        const result = await app.request(`/v1/${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            Authorization: c.req.header("authorization") ?? "",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
        if (!result.ok) throw new Error("Memory unavailable");
        return result.json();
      });
      await mcp.connect(transport);
      try {
        return await transport.handleRequest(c.req.raw);
      } finally {
        await mcp.close();
      }
    });
  }
  app.post("/v1/turns", async (c) => {
    const grant = c.get("grant");
    if (grant.access === "read") return c.json({ error: "forbidden" }, 403);
    const parsed = turn.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "invalid-turn" }, 400);
    return c.json(
      { queued: store.enqueue(grant.owner, parsed.data, quietMs) },
      202,
    );
  });
  app.post("/v1/recall", async (c) => {
    const grant = c.get("grant");
    const parsed = query.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "invalid-query" }, 400);
    if (
      grant.access === "read" &&
      parsed.data.project &&
      parsed.data.project !== grant.project
    ) {
      return c.json({ error: "forbidden" }, 403);
    }
    if (
      parsed.data.session &&
      store.optedOut(grant.owner, "opencode", parsed.data.session)
    )
      return c.json({ matches: [], disabled: true });
    const matches = options?.recall
      ? await options.recall(grant.owner, parsed.data)
      : uniqueMatches(
          store.recall(grant.owner, { ...parsed.data, limit: 15 }),
          parsed.data.mode === "history",
        ).slice(0, parsed.data.limit);
    return c.json({ matches });
  });
  app.get("/v1/profile", (c) =>
    c.json({ profile: uniqueMatches(store.profile(c.get("grant").owner)) }),
  );
  app.get("/v1/status", (c) => {
    const { owner } = c.get("grant");
    return c.json({
      jobs: store.status(owner),
      modelCallsToday: store.modelCalls(owner),
      providerRetryAt: store.providerRetryAt(),
    });
  });
  app.get("/v1/facts/:id", (c) => {
    const grant = c.get("grant");
    const parsed = reference.safeParse(c.req.query());
    if (!parsed.success || !id.safeParse(c.req.param("id")).success)
      return c.json({ error: "invalid-reference" }, 400);
    if (
      grant.access === "read" &&
      parsed.data.project &&
      parsed.data.project !== grant.project
    ) {
      return c.json({ error: "forbidden" }, 403);
    }
    const fact = store.fact(
      grant.owner,
      c.req.param("id"),
      parsed.data.project,
    );
    return fact
      ? c.json({
          fact,
          history: store.history(grant.owner, fact.id, parsed.data.project),
        })
      : c.notFound();
  });
  app.post("/v1/forget", async (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    const parsed = reference
      .extend({ id: z.uuid(), confirm: z.literal(true) })
      .safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "confirmation-required" }, 400);
    return c.json({
      forgotten: store.forget(grant.owner, parsed.data.id, parsed.data.project),
    });
  });
  app.post("/v1/correct", async (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    const parsed = reference
      .extend({
        id: z.uuid(),
        text: z.string().trim().min(5).max(500),
        eventDate: day.optional(),
        confirm: z.literal(true),
      })
      .safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "invalid-correction" }, 400);
    const result = store.correct(grant.owner, parsed.data);
    return result.error
      ? c.json(
          { error: result.error },
          result.error === "stale-fact" ? 409 : 400,
        )
      : c.json(result);
  });
  app.post("/v1/opt-out", async (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    const parsed = sessionRef.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!parsed.success) return c.json({ error: "invalid-session" }, 400);
    store.optOut(grant.owner, parsed.data.source, parsed.data.session);
    return c.json({ optedOut: true });
  });
  app.post("/v1/source-deleted", async (c) => {
    const grant = c.get("grant");
    if (grant.access === "read") return c.json({ error: "forbidden" }, 403);
    const parsed = sessionRef.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!parsed.success || parsed.data.source !== "opencode")
      return c.json({ error: "invalid-session" }, 400);
    store.purgeSession(grant.owner, parsed.data.source, parsed.data.session);
    return c.json({ removed: true });
  });
  app.get("/v1/dreams", (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    const parsed = reference.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "invalid-reference" }, 400);
    return c.json({
      enabled: Boolean(options?.dreams),
      reviews: store.dreamReviews(grant.owner, parsed.data.project),
    });
  });
  app.post("/v1/dreams", (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    if (!options?.dreams) return c.json({ error: "dreaming-disabled" }, 409);
    return c.json(
      { queued: store.enqueueDream(grant.owner, undefined, true) },
      202,
    );
  });
  app.get("/v1/import/candidates", (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    const parsed = reference.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "invalid-reference" }, 400);
    return c.json({
      candidates: store.staged(grant.owner, parsed.data.project),
    });
  });
  app.post("/v1/import/candidate", async (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    const parsed = archiveCandidate.safeParse(
      await c.req.json().catch(() => undefined),
    );
    if (!parsed.success) return c.json({ error: "invalid-candidate" }, 400);
    return c.json({ accepted: store.stageCandidate(grant.owner, parsed.data) });
  });
  app.post("/v1/import/drop-candidate", async (c) => {
    const grant = c.get("grant");
    if (grant.access !== "admin") return c.json({ error: "forbidden" }, 403);
    const parsed = reference
      .extend({
        id: z.string().regex(/^[a-f0-9]{64}$/),
        confirm: z.literal(true),
      })
      .safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "confirmation-required" }, 400);
    return c.json({
      removed: store.dropCandidate(
        grant.owner,
        parsed.data.id,
        parsed.data.project,
      ),
    });
  });
  return app;
}
