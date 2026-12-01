// Run after pnpm build. Reuse only the existing authorized Nexus file reference.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import ts from "typescript";
import { readProviderKey } from "../dist/worker/credentials.js";

const binary = process.argv[2];
if (!binary)
  throw new Error("Pass the path to the verified OpenCode server binary");
const sourceConfig =
  process.env.CHAMBER_BENCH_NEXUS_CONFIG ??
  join(homedir(), ".config/opencode/opencode.jsonc");
const parsed = ts.parseConfigFileTextToJson(
  sourceConfig,
  readFileSync(sourceConfig, "utf8"),
);
const provider = parsed.config?.providers?.["fireworks-ai"];
const file = /^\{file:([^}]+)\}$/u.exec(provider?.settings?.apiKey ?? "")?.[1];
if (parsed.error || !file || !provider.models?.auto)
  throw new Error(
    "The authorized Nexus provider and its file reference must already be configured",
  );
const reference = file.startsWith("~/")
  ? join(homedir(), file.slice(2))
  : isAbsolute(file)
    ? file
    : resolve(dirname(sourceConfig), file);

if (process.argv.includes("--direct")) {
  readProviderKey(reference);
  const child = spawn(
    process.execPath,
    ["tests/host-smoke.mjs", binary, "--nexus"],
    {
      env: {
        PATH: process.env.PATH,
        HOME: homedir(),
        CHAMBER_BENCH_NEXUS_KEY_FILE: reference,
      },
      stdio: "inherit",
    },
  );
  process.exitCode = await new Promise((done, fail) => {
    child.once("error", fail);
    child.once("close", (exit) => done(exit ?? 1));
  });
  process.exit(process.exitCode);
}

const reservation = createServer();
await new Promise((done) => reservation.listen(0, "127.0.0.1", done));
const port = reservation.address().port;
await new Promise((done) => reservation.close(done));
const origin = `http://127.0.0.1:${port}`;
const scratch = mkdtempSync("/tmp/opencode/chamber-nexus-broker-");
const password = randomBytes(24).toString("hex");
let server;
try {
  const configHome = join(scratch, ".config", "opencode");
  mkdirSync(configHome, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(configHome, "opencode.json"),
    JSON.stringify({
      providers: {
        "fireworks-ai": {
          ...provider,
          settings: { ...provider.settings, apiKey: `{file:${reference}}` },
        },
      },
    }),
    { mode: 0o600 },
  );
  const isolated = {
    PATH: process.env.PATH,
    HOME: scratch,
    XDG_RUNTIME_DIR: scratch,
    OPENCODE_SERVER_PASSWORD: password,
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    OPENCODE_DISABLE_FREE_MODELS: "true",
  };
  server = spawn(
    binary,
    ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: scratch,
      env: isolated,
      stdio: "ignore",
    },
  );
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    const response = await fetch(`${origin}/api/info`, {
      headers: { Authorization: authorization },
      signal: AbortSignal.timeout(1000),
    }).catch(() => undefined);
    if (response?.ok) {
      ready = true;
      break;
    }
    if (server.exitCode !== null) break;
    await delay(100);
  }
  if (!ready)
    throw new Error("The isolated OpenCode Nexus broker did not start");
  const benchmark = spawn(
    process.execPath,
    ["tests/host-smoke.mjs", binary, "--nexus"],
    {
      env: {
        ...isolated,
        CHAMBER_BENCH_BROKER_URL: origin,
        CHAMBER_BENCH_BROKER_CLI: binary,
        ...(process.env.CHAMBER_BENCH_NEXUS_MODEL && {
          CHAMBER_BENCH_NEXUS_MODEL: process.env.CHAMBER_BENCH_NEXUS_MODEL,
        }),
      },
      stdio: "inherit",
    },
  );
  process.exitCode = await new Promise((done, fail) => {
    benchmark.once("error", fail);
    benchmark.once("close", (exit) => done(exit ?? 1));
  });
} finally {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((done) => server.once("close", done));
    server.kill();
    await Promise.race([exited, delay(2000)]);
    if (server.exitCode === null && server.signalCode === null)
      server.kill("SIGKILL");
    await exited;
  }
  rmSync(scratch, { recursive: true, force: true });
}
