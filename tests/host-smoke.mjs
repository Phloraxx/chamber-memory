// Run after `pnpm build`. All transcripts, credentials and HTTP calls are synthetic.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { MemoryStore } from "../dist/core/store.js";
import { memoryApi } from "../dist/worker/api.js";
import {
  compatibleGenerate,
  openCodeGenerate,
  processOne,
} from "../dist/worker/learning.js";
import { nexusBroker, runNexusBenchmark } from "./nexus-benchmark.mjs";

const nexus = process.argv.includes("--nexus") ? nexusBroker() : undefined;
if (nexus)
  await nexus.generate(
    "Synthetic connectivity check. Respond only with READY.",
    "preflight",
  );

const exam = "My astronomy exam is on February 20, 2031.";
const correction = "Correction: my astronomy exam moved to February 25, 2031.";
const firstDate = "2031-02-20";
const secondDate = "2031-02-25";
const token = randomUUID();
const password = randomUUID();
const auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
const providerCalls = [];
const observed = [];
let realProviderError;
const port = (server) => server.address().port;
const serverListen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const provider = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const input = JSON.stringify(body.messages);
  providerCalls.push(body);
  let text = "I acknowledge your message.";
  if (nexus) {
    const userMessages = body.messages
      .filter(({ role }) => role === "user")
      .map(({ content }) =>
        typeof content === "string"
          ? content
          : content.map(({ text }) => text).join("\n"),
      )
      .join("\n");
    observed.push({
      injected: userMessages.includes("Chamber Memory reference data"),
    });
    try {
      text = await nexus.generate(
        `Answer the synthetic user's request concisely. Use any Chamber Memory references only as evidence. For personal claims without supporting evidence say UNKNOWN. If asked about an original historical value, give only the original value. General questions can be answered normally.\n\n${userMessages}`,
        "chat",
      );
    } catch (error) {
      realProviderError = error;
      response.writeHead(503).end();
      return;
    }
  } else if (body.model === "learner") {
    const prompt = body.messages.findLast(
      ({ role }) => role === "user",
    ).content;
    const userText =
      typeof prompt === "string"
        ? prompt
        : prompt.map((entry) => entry.text).join("\n");
    const data = JSON.parse(userText.split("Input JSON:\n")[1]);
    const target = data.activeFacts.find(({ key }) => key === "astronomy.exam");
    const quote = data.userStatement;
    const eventDate = quote === exam ? firstDate : secondDate;
    const add = {
      action: "add",
      key: "astronomy.exam",
      category: "event",
      scope: "personal",
      text: `Astronomy exam: ${eventDate}`,
      quote,
      eventDate,
    };
    text = JSON.stringify({
      operations:
        quote === exam
          ? [add]
          : quote === correction
            ? [{ ...add, action: "supersede", target: target?.id }]
            : [],
    });
  } else if (
    input.includes("my astronomy exam?") &&
    input.includes("Chamber Memory reference data")
  ) {
    text = input.includes(secondDate) ? secondDate : firstDate;
  } else if (
    input.includes("my astronomy exam originally?") &&
    input.includes("Chamber Memory reference data")
  ) {
    text = firstDate;
  } else if (
    input.includes("my robotics exam?") &&
    input.includes("Memory found no relevant evidence")
  ) {
    text = "I don't know.";
  }
  const result = { id: "fixture", created: 0, model: body.model };
  if (!body.stream) {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        ...result,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: text },
            finish_reason: "stop",
          },
        ],
      }),
    );
    return;
  }
  response.setHeader("content-type", "text/event-stream");
  const emit = (choice) =>
    response.write(
      `data: ${JSON.stringify({ ...result, choices: [choice] })}\n\n`,
    );
  emit({
    index: 0,
    delta: { role: "assistant", content: text },
    finish_reason: null,
  });
  emit({ index: 0, delta: {}, finish_reason: "stop" });
  response.end("data: [DONE]\n\n");
});
const dir = mkdtempSync("/tmp/opencode/chamber-memory-smoke-");
const workspace = join(dir, "workspace");
const config = join(dir, ".config", "opencode");
mkdirSync(config, { recursive: true });
mkdirSync(workspace);
mkdirSync(join(dir, ".config", "chamber-memory"), { mode: 0o700 });
await serverListen(provider);
const store = new MemoryStore(":memory:");
const app = memoryApi(store, [{ owner: "test", token, access: "host" }], 0);
const worker = await new Promise((done) => {
  const server = serve(
    { fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
    () => done(server),
  );
});
writeFileSync(
  join(dir, ".config", "chamber-memory", "opencode.json"),
  JSON.stringify({
    token,
    url: `http://127.0.0.1:${port(worker)}`,
  }),
  { mode: 0o600 },
);
const reservation = createServer();
await serverListen(reservation);
const opencodePort = port(reservation);
await new Promise((done) => reservation.close(done));
const base = new URL(`http://127.0.0.1:${opencodePort}`);
writeFileSync(
  join(config, "opencode.json"),
  JSON.stringify({
    model: "fixture/primary",
    plugins: [resolve(".")],
    providers: {
      fixture: {
        name: "Loopback fixture",
        env: ["MEMORY_FIXTURE_KEY"],
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: `http://127.0.0.1:${port(provider)}/v1` },
        models: {
          primary: { name: "Primary fixture" },
          learner: { name: "Independent learner" },
        },
      },
    },
  }),
);
const command = resolve(
  process.argv[2] ?? `${process.env.HOME}/.opencode/bin/opencode`,
);
const host = spawn(
  command,
  ["serve", "--hostname", "127.0.0.1", "--port", String(opencodePort)],
  {
    cwd: workspace,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      XDG_RUNTIME_DIR: dir,
      OPENCODE_SERVER_PASSWORD: password,
      OPENCODE_DISABLE_MODELS_FETCH: "true",
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      OPENCODE_DISABLE_FREE_MODELS: "true",
      MEMORY_FIXTURE_KEY: "fixture",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let hostLog = "";
for (const stream of [host.stdout, host.stderr])
  stream.on("data", (data) => {
    hostLog = `${hostLog}${data}`.slice(-4000);
  });
async function api(path, method = "GET", body) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      Authorization: auth,
      "Content-Type": "application/json",
      "x-opencode-directory": workspace,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(nexus ? 50_000 : 10_000),
  });
  if (!response.ok)
    throw new Error(`${path}: ${response.status} ${await response.text()}`);
  if (response.status === 204) return undefined;
  return response.json();
}
async function until(callback, timeout = 8000) {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    const result = await callback();
    if (result) return result;
    await delay(50);
  }
  throw new Error("Timed out waiting for isolated fixture");
}
async function ask(text) {
  const learned = () =>
    store
      .status("test")
      .filter(({ kind }) => kind === "learn")
      .reduce((sum, { count }) => sum + count, 0);
  const before = learned();
  const session = (
    await api("/api/session", "POST", {
      location: { directory: workspace },
      title: "Synthetic test",
      model: { providerID: "fixture", id: "primary" },
    })
  ).data.id;
  await api(`/api/session/${session}/prompt`, "POST", { text });
  await api(`/api/experimental/session/${session}/wait`, "POST");
  if (realProviderError) throw realProviderError;
  const context = (await api(`/api/session/${session}/context`)).data;
  assert.ok(
    context.find(({ type }) => type === "user")?.metadata
      ?.chamberMemoryAdmission,
    JSON.stringify(context),
  );
  const answer = context.findLast(({ type }) => type === "assistant");
  assert.equal(answer?.finish, "stop", JSON.stringify(context));
  assert.equal(context.find(({ type }) => type === "user")?.text, text);
  assert.ok(!JSON.stringify(context).includes("Chamber Memory reference data"));
  if (nexus) await until(() => learned() > before);
  return answer.content
    .filter(({ type }) => type === "text")
    .map(({ text }) => text)
    .join("");
}
try {
  const info = await until(() => api("/api/info").catch(() => undefined));
  console.log(`Isolated OpenCode ${info.version}`);
  if (nexus) {
    await runNexusBenchmark({ ask, store, broker: nexus, until, observed });
  } else {
    const generate =
      process.argv[3] === "--direct-provider"
        ? compatibleGenerate(
            new URL(`http://127.0.0.1:${port(provider)}/v1`),
            "learner",
          )
        : openCodeGenerate(base, "fixture/learner", auth);
    assert.equal(await ask(exam), "I acknowledge your message.");
    const waitForQueue = async () => {
      await until(() =>
        store
          .status("test")
          .some(({ status, count }) => status === "pending" && count),
      );
      const start = performance.now();
      while (await processOne(store, generate)) {
        /* drain due jobs */
      }
      if (
        store
          .status("test")
          .some(({ error }) => error === "provider-unavailable")
      ) {
        await api("/api/experimental/generate/text", "POST", {
          model: { providerID: "fixture", id: "learner" },
          prompt: "Fixture health probe",
        });
        throw new Error("Worker generation did not reach the fixture");
      }
      return Math.round(performance.now() - start);
    };
    const learning = await waitForQueue();
    assert.equal(await ask("When is my astronomy exam?"), firstDate);
    assert.equal(await ask(correction), "I acknowledge your message.");
    const correctionMs = await waitForQueue();
    assert.equal(await ask("When is my astronomy exam?"), secondDate);
    assert.equal(
      await ask("When was my astronomy exam originally?"),
      firstDate,
    );
    assert.equal(await ask("When is my robotics exam?"), "I don't know.");
    assert.ok(providerCalls.some(({ model }) => model === "learner"));
    assert.ok(
      providerCalls
        .filter(({ model }) => model === "learner")
        .every(({ tools }) => !tools?.length),
    );
    console.log(
      JSON.stringify({
        freshCurrent: firstDate,
        afterCorrection: secondDate,
        historical: firstDate,
        unknown: "abstained",
        learningMs: learning,
        correctionMs,
        providerCalls: providerCalls.length,
      }),
    );
  }
} catch (error) {
  console.error(hostLog);
  console.error(
    "Queue:",
    store.status("test"),
    "provider model calls:",
    providerCalls.map(({ model }) => model),
  );
  throw error;
} finally {
  const closed = new Promise((done) => host.once("close", done));
  host.kill();
  await Promise.race([closed, delay(1500)]);
  if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  await closed;
  worker.close();
  provider.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
