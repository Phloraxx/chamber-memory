#!/usr/bin/env node
/**
 * Isolated real-worker check. Starts the repository worker (dist build) with a
 * temporary database on 127.0.0.1:4771, fronts it with the extension proxy, and
 * exercises the panel routes. Refuses to run if 4771 is already in use, so it
 * can never talk to the supervised production worker.
 *
 *   pnpm build && node extension/scripts/worker-fixture-check.mjs
 */
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { createProxy } from "../service/proxy.js";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const workerEntry = join(repo, "dist/worker/main.js");
const HOST_TOKEN = "H".repeat(40);
const ADMIN_TOKEN = "A".repeat(40);
const OPENCODE_TOKEN = "O".repeat(40);

if (!existsSync(workerEntry)) {
  console.error("Build the worker first: pnpm build");
  process.exit(2);
}

const portFree = () =>
  new Promise((done) => {
    const server = createNetServer();
    server.once("error", () => done(false));
    server.listen(4771, "127.0.0.1", () => server.close(() => done(true)));
  });
if (!(await portFree())) {
  console.error(
    "127.0.0.1:4771 is already in use; refusing to touch a running worker.",
  );
  process.exit(2);
}

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const opencode = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/api/session/ses_fixture") {
    return json(res, 200, {
      data: { id: "ses_fixture", projectID: "oc_fixture" },
    });
  }
  return json(res, 404, { error: "not-found" });
});
await new Promise((ready) => opencode.listen(0, "127.0.0.1", ready));

const home = mkdtempSync(join(tmpdir(), "cm-worker-fixture-"));
chmodSync(home, 0o700);
const db = join(home, "memory.db");
const config = join(home, "extension.json");
writeFileSync(config, JSON.stringify({ token: ADMIN_TOKEN }), { mode: 0o600 });
chmodSync(config, 0o600);

const child = spawn(process.execPath, [workerEntry], {
  env: {
    PATH: process.env.PATH ?? "",
    HOME: home,
    CHAMBER_MEMORY_DB: db,
    CHAMBER_MEMORY_PORT: "4771",
    CHAMBER_MEMORY_TOKEN: HOST_TOKEN,
    CHAMBER_MEMORY_ADMIN_TOKEN: ADMIN_TOKEN,
    CHAMBER_MEMORY_OPENCODE_URL: `http://127.0.0.1:${opencode.address().port}`,
    CHAMBER_MEMORY_MODEL: "fixture/model",
    CHAMBER_MEMORY_DREAM_MODEL: "fixture/dream",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
child.stdout.on("data", (chunk) => {
  output += chunk;
});
child.stderr.on("data", (chunk) => {
  output += chunk;
});

const stop = async () => {
  child.kill("SIGTERM");
  await new Promise((done) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done();
    }, 3_000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
  opencode.close();
  rmSync(home, { recursive: true, force: true });
};

const base = "http://127.0.0.1:4771";
const deadline = Date.now() + 15_000;
let ready = false;
while (Date.now() < deadline) {
  try {
    const response = await fetch(`${base}/health`);
    if (response.ok) {
      ready = true;
      break;
    }
  } catch {
    // starting
  }
  await new Promise((done) => setTimeout(done, 100));
}
if (!ready) {
  console.error(`worker did not start:\n${output}`);
  await stop();
  process.exit(1);
}

const proxy = createProxy({
  origin: base,
  configPath: config,
  opencodeUrl: `http://127.0.0.1:${opencode.address().port}`,
  opencodeToken: OPENCODE_TOKEN,
});
const ask = (method, path, options = {}) =>
  proxy.handle({ method, path, ...options });

const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
};

try {
  const health = await ask("GET", "/api/health");
  check("worker up", health.body.worker === "up", JSON.stringify(health.body));
  check(
    "provisioned",
    health.body.provisioned === true,
    JSON.stringify(health.body),
  );

  const profile = await ask("GET", "/api/profile");
  check(
    "profile read",
    profile.status === 200 && Array.isArray(profile.body.profile),
    JSON.stringify(profile.body),
  );

  const status = await ask("GET", "/api/status");
  check(
    "queue read",
    status.status === 200 && Array.isArray(status.body.jobs),
    JSON.stringify(status.body),
  );

  const dreams = await ask("GET", "/api/dreams");
  check(
    "dreams enabled",
    dreams.status === 200 && dreams.body.enabled === true,
    JSON.stringify(dreams.body),
  );
  check(
    "dreams reviews",
    Array.isArray(dreams.body.reviews),
    JSON.stringify(dreams.body),
  );

  const project = await ask("GET", "/api/project", {
    query: new URLSearchParams("session=ses_fixture"),
  });
  check(
    "project id",
    project.body.project === "oc_fixture",
    JSON.stringify(project.body),
  );
  check(
    "not path_ id",
    !String(project.body.project).startsWith("path_"),
    JSON.stringify(project.body),
  );

  const queued = await ask("POST", "/api/dreams");
  check(
    "dream queued",
    queued.status === 202 && queued.body.queued === true,
    JSON.stringify(queued.body),
  );

  const factId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const seed = new Database(db);
  seed
    .prepare(
      "insert into facts (id, owner, scope, key, category, text, event_date, standing, valid_from, valid_until, recorded_at, supersedes) values (?, ?, ?, ?, ?, ?, null, 0, ?, null, ?, null)",
    )
    .run(
      factId,
      "local",
      "personal",
      "preference.drink",
      "preference",
      "Prefers tea over coffee",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
    );
  seed.close();

  const correct = await ask("POST", "/api/correct", {
    body: {
      id: factId,
      text: "Prefers green tea now",
      confirm: true,
    },
  });
  check(
    "correction accepted",
    correct.status === 200 &&
      correct.body.fact?.text === "Prefers green tea now",
    JSON.stringify(correct.body),
  );
  const fact = await ask("GET", `/api/facts/${factId}`);
  const history = Array.isArray(fact.body.history) ? fact.body.history : [];
  check(
    "prior version kept",
    history.length === 2 && history.some((version) => version.validUntil),
    JSON.stringify(
      fact.body.history?.map((version) => ({
        text: version.text,
        validUntil: version.validUntil,
      })),
    ),
  );
  check(
    "manual evidence kept",
    Boolean(
      correct.body.fact?.evidence?.some(
        (source) =>
          source.source === "manual" &&
          source.quote === "Prefers green tea now",
      ),
    ),
    JSON.stringify({ fact: correct.body.fact, history }),
  );
} finally {
  await stop();
}

let failed = 0;
for (const entry of checks) {
  if (!entry.ok) failed += 1;
  console.log(
    `${entry.ok ? "ok" : "FAIL"}  ${entry.name}${entry.ok ? "" : `: ${entry.detail}`}`,
  );
}
console.log(
  `\n${checks.length - failed}/${checks.length} real-worker checks passed`,
);
process.exit(failed === 0 ? 0 : 1);
