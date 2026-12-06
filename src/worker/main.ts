import { homedir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { z } from "zod";
import { MemoryStore } from "../core/store.js";
import { memoryApi } from "./api.js";
import { readProviderKey } from "./credentials.js";
import { hybridRecall, loadEmbedder } from "./embedding.js";
import {
  compatibleGenerate,
  openCodeGenerate,
  processOne,
} from "./learning.js";
import { syncMarkdownMirror } from "./markdown.js";

const loopback = z.url().refine((url) => {
  const parsed = new URL(url);
  return (
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1" &&
    !parsed.username &&
    !parsed.password
  );
});
const token = z.string().regex(/^[A-Za-z0-9_-]{32,}$/);
const env = z
  .object({
    CHAMBER_MEMORY_DB: z
      .string()
      .default(join(homedir(), ".local/state/chamber-memory/memory.db")),
    CHAMBER_MEMORY_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .default(4771),
    CHAMBER_MEMORY_TOKEN: token,
    CHAMBER_MEMORY_ADMIN_TOKEN: token.optional(),
    CHAMBER_MEMORY_READ_TOKEN: token.optional(),
    CHAMBER_MEMORY_MCP_TOKEN: token.optional(),
    CHAMBER_MEMORY_OWNER: z.string().min(1).max(100).default("local"),
    CHAMBER_MEMORY_QUIET_MS: z.coerce
      .number()
      .int()
      .min(0)
      .max(3_600_000)
      .default(120_000),
    CHAMBER_MEMORY_DAILY_CALLS: z.coerce
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(150),
    CHAMBER_MEMORY_OPENCODE_URL: loopback.optional(),
    CHAMBER_MEMORY_OPENCODE_AUTHORIZATION: z.string().optional(),
    CHAMBER_MEMORY_PROVIDER_URL: z.url().optional(),
    CHAMBER_MEMORY_PROVIDER_KEY: z.string().optional(),
    CHAMBER_MEMORY_PROVIDER_KEY_FILE: z.string().min(1).optional(),
    CHAMBER_MEMORY_MODEL: z.string().min(3),
    CHAMBER_MEMORY_DREAM_MODEL: z.string().min(3).optional(),
    CHAMBER_MEMORY_DREAM_HOUR_UTC: z.coerce
      .number()
      .int()
      .min(0)
      .max(23)
      .default(3),
    CHAMBER_MEMORY_EMBEDDING_DIR: z.string().optional(),
    CHAMBER_MEMORY_MARKDOWN_DIR: z.string().min(1).optional(),
  })
  .safeParse(process.env);
if (!env.success) {
  console.error(
    "Invalid worker settings:",
    env.error.issues.map((issue) => issue.path.join(".")).join(", "),
  );
  process.exit(2);
}
const config = env.data;
const owner = config.CHAMBER_MEMORY_OWNER;
const hostToken = config.CHAMBER_MEMORY_TOKEN;
const adminToken = config.CHAMBER_MEMORY_ADMIN_TOKEN;
const readToken = config.CHAMBER_MEMORY_READ_TOKEN;
const mcpToken = config.CHAMBER_MEMORY_MCP_TOKEN;
const tokens = [hostToken, adminToken, readToken, mcpToken].filter(Boolean);
if (new Set(tokens).size !== tokens.length)
  throw new Error("Use distinct service tokens");
process.umask(0o077);
const {
  CHAMBER_MEMORY_OPENCODE_URL: openCodeUrl,
  CHAMBER_MEMORY_PROVIDER_URL: providerUrl,
} = config;
if (Boolean(openCodeUrl) === Boolean(providerUrl))
  throw new Error("Configure exactly one memory provider path");
const keyFile = config.CHAMBER_MEMORY_PROVIDER_KEY_FILE;
if (keyFile && (config.CHAMBER_MEMORY_PROVIDER_KEY || !providerUrl))
  throw new Error(
    "Configure the provider key file only for the direct provider, without an inline key",
  );
const providerKey = keyFile
  ? readProviderKey(keyFile)
  : config.CHAMBER_MEMORY_PROVIDER_KEY;
function provider(model: string) {
  if (providerUrl)
    return compatibleGenerate(new URL(providerUrl), model, providerKey);
  if (!openCodeUrl) throw new Error("Missing OpenCode provider URL");
  return openCodeGenerate(
    new URL(openCodeUrl),
    model,
    config.CHAMBER_MEMORY_OPENCODE_AUTHORIZATION,
  );
}
const generate = provider(config.CHAMBER_MEMORY_MODEL);
const consolidate = config.CHAMBER_MEMORY_DREAM_MODEL
  ? provider(config.CHAMBER_MEMORY_DREAM_MODEL)
  : undefined;
const store = new MemoryStore(config.CHAMBER_MEMORY_DB);
const refreshMarkdown = () => {
  if (!config.CHAMBER_MEMORY_MARKDOWN_DIR) return;
  try {
    syncMarkdownMirror(store, owner, config.CHAMBER_MEMORY_MARKDOWN_DIR);
  } catch (error) {
    console.error(
      "Markdown mirror sync failed:",
      error instanceof Error ? error.message : String(error),
    );
  }
};
refreshMarkdown();
let hybrid: ReturnType<typeof hybridRecall> | undefined;
if (config.CHAMBER_MEMORY_EMBEDDING_DIR) {
  void loadEmbedder(config.CHAMBER_MEMORY_EMBEDDING_DIR)
    .then((embed) => {
      hybrid = hybridRecall(store, embed);
      console.info("Local embeddings ready");
    })
    .catch(() =>
      console.error("Local embeddings unavailable; using lexical recall"),
    );
}
const app = memoryApi(
  store,
  [
    { token: hostToken, owner, access: "host" },
    ...(adminToken
      ? [{ token: adminToken, owner, access: "admin" as const }]
      : []),
    ...(readToken
      ? [{ token: readToken, owner, access: "read" as const }]
      : []),
    ...(mcpToken ? [{ token: mcpToken, owner, access: "mcp" as const }] : []),
  ],
  config.CHAMBER_MEMORY_QUIET_MS,
  {
    dreams: Boolean(consolidate),
    recall: async (scope, request) =>
      hybrid ? hybrid.recall(scope, request) : store.recall(scope, request),
    onMutate: refreshMarkdown,
  },
);
const server = serve(
  { fetch: app.fetch, hostname: "127.0.0.1", port: config.CHAMBER_MEMORY_PORT },
  ({ port }) => {
    console.info(`Chamber Memory ready on 127.0.0.1:${port}`);
  },
);

let running: Promise<boolean> | undefined;
let embeddingFailed = false;
let lastDreamDay: string | undefined;
const timer = setInterval(() => {
  if (running) return;
  const date = new Date();
  const day = date.toISOString().slice(0, 10);
  if (
    consolidate &&
    date.getUTCHours() >= config.CHAMBER_MEMORY_DREAM_HOUR_UTC &&
    day !== lastDreamDay &&
    store.hasDreamFacts(owner)
  ) {
    store.enqueueDream(owner, day);
    lastDreamDay = day;
  }
  running = processOne(
    store,
    generate,
    consolidate,
    config.CHAMBER_MEMORY_DAILY_CALLS,
  )
    .then(async (processed) => {
      if (processed) refreshMarkdown();
      if (!processed && hybrid && !embeddingFailed) {
        await hybrid.indexOne().catch(() => {
          embeddingFailed = true;
          console.error("Embedding indexing paused until worker restart");
        });
      }
      return processed;
    })
    .catch(() => {
      console.error("Memory processor unavailable");
      return false;
    })
    .finally(() => {
      running = undefined;
    });
}, 500);

async function stop() {
  clearInterval(timer);
  const closed = new Promise<void>((done) => server.close(() => done()));
  await Promise.all([closed, running]);
  store.close();
}
process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
