#!/usr/bin/env node
/**
 * Isolated browser proof for the panel and proxy. No OpenChamber instance and
 * no live worker: a stub worker, a temp 0600 admin-token file, a fake host frame
 * that speaks the SDK protocol, and the cached Chromium.
 *
 *   node extension/scripts/browser-check.mjs
 */
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createProxy } from "../service/proxy.js";

const here = dirname(fileURLToPath(import.meta.url));
const panelRoot = resolve(here, "../panel");
const TOKEN = "B".repeat(40);
const OPENCODE_TOKEN = "O".repeat(40);

let fact = {
  id: "11111111-1111-4111-8111-111111111111",
  scope: "personal",
  key: "preference.drink",
  category: "preference",
  text: "Prefers tea over coffee",
  eventDate: null,
  standing: true,
  validFrom: "2026-11-01T10:00:00.000Z",
  validUntil: null,
  recordedAt: "2026-11-01T10:00:00.000Z",
  supersedes: null,
  evidence: [
    {
      source: "opencode",
      session: "ses_demo",
      message: "msg_1",
      time: "2026-11-01T10:00:00.000Z",
      quote: "I prefer tea over coffee.",
    },
  ],
};
let history = [fact];

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const worker = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/health") return json(res, 200, { ready: true });
  if (req.headers.authorization !== `Bearer ${TOKEN}`)
    return json(res, 401, { error: "unauthorized" });
  if (url.pathname === "/v1/profile")
    return json(res, 200, { profile: [fact] });
  if (url.pathname === "/v1/status") {
    return json(res, 200, {
      providerRetryAt: "2031-02-20T10:00:00.000Z",
      jobs: [
        { kind: "learn", status: "pending", error: null, count: 2 },
        { kind: "learn", status: "done", error: null, count: 9 },
      ],
    });
  }
  if (url.pathname === "/v1/recall") return json(res, 200, { matches: [fact] });
  if (url.pathname === `/v1/facts/${fact.id}`)
    return json(res, 200, { fact, history });
  if (url.pathname === "/v1/forget") return json(res, 200, { forgotten: true });
  if (url.pathname === "/v1/opt-out") return json(res, 200, { optedOut: true });
  if (url.pathname === "/v1/dreams") {
    if (req.method === "POST") return json(res, 202, { queued: true });
    return json(res, 200, {
      enabled: true,
      reviews: [
        {
          id: "r1",
          first: fact.id,
          second: "22222222-2222-4222-8222-222222222222",
          kind: "conflict",
          recordedAt: "2026-11-20T10:00:00.000Z",
        },
      ],
    });
  }
  if (url.pathname === "/v1/correct") {
    const previous = fact;
    fact = { ...fact, text: "Prefers green tea now" };
    history = [fact, previous];
    return json(res, 200, { fact });
  }
  return json(res, 404, { error: "not-found" });
});

const opencode = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.headers.authorization !== `Bearer ${OPENCODE_TOKEN}`)
    return json(res, 401, { error: "unauthorized" });
  if (url.pathname === "/api/session/ses_demo")
    return json(res, 200, { data: { id: "ses_demo", projectID: "oc_demo" } });
  return json(res, 404, { error: "not-found" });
});

const home = mkdtempSync(join(tmpdir(), "cm-browser-"));
chmodSync(home, 0o700);
const config = join(home, "extension.json");
writeFileSync(config, JSON.stringify({ token: TOKEN }), { mode: 0o600 });
chmodSync(config, 0o600);

await new Promise((ready) => worker.listen(0, "127.0.0.1", ready));
await new Promise((ready) => opencode.listen(0, "127.0.0.1", ready));
const proxy = createProxy({
  origin: `http://127.0.0.1:${worker.address().port}`,
  configPath: config,
  opencodeUrl: `http://127.0.0.1:${opencode.address().port}`,
  opencodeToken: OPENCODE_TOKEN,
});

const harness = `<!doctype html><html><body style="margin:0">
<iframe id="f" src="/panel/index.html" style="width:420px;height:720px;border:0"></iframe>
<pre id="out" style="white-space:pre-wrap"></pre>
<script>
const frame = document.getElementById('f');
const channel = 'openchamber.sdk';
const envelope = { channel, v: 1 };
const post = (message) => frame.contentWindow.postMessage(message, '*');
const result = (id, payload) => post({ ...envelope, type: 'result', id, ok: true, payload });
const fail = (id, error) => post({ ...envelope, type: 'result', id, ok: false, error: String(error) });
const ready = {
  ...envelope, type: 'ready',
  payload: {
    theme: {
      mode: 'dark',
      tokens: {
        background: '#101010', elevated: '#181818', foreground: '#e8e8e8', muted: '#8a8a8a',
        subtle: '#202020', border: '#2a2a2a', hover: 'rgba(255,255,255,0.06)', selection: '#264f78',
        focus: '#4c9aff', primary: '#4c9aff', mutedSurface: '#161616', elevatedForeground: '#f0f0f0',
        active: '#222222', selectionForeground: '#ffffff', primaryForeground: '#0b0b0b',
        primaryText: '#4c9aff', successText: '#6fcf97', warningText: '#f2c94c', errorText: '#eb5757',
        infoText: '#56ccf2', success: '#27ae60', warning: '#f2994a', error: '#eb5757', info: '#2d9cdb',
        font: 'system-ui, sans-serif', mono: 'ui-monospace, monospace', radius: '10px'
      }
    },
    locale: 'en', directory: '/work/demo',
    session: { id: 'ses_demo', title: 'Demo', busy: false },
    surface: 'panel',
    connection: { connected: false, account: null },
    settings: {},
    item: null
  }
};
window.addEventListener('message', async (event) => {
  if (event.source !== frame.contentWindow) return;
  const message = event.data;
  if (!message || message.channel !== channel || message.v !== 1) return;
  if (message.type === 'workspace-read') {
    return result(message.id, {
      kind: 'projects', state: 'ready',
      projects: [{ id: 'demo', name: 'Demo', directory: '/work/demo' }]
    });
  }
  if (message.type === 'service-request') {
    try {
      const query = message.payload.query ? '?' + new URLSearchParams(message.payload.query) : '';
      const response = await fetch(message.payload.path + query, {
        method: message.payload.method,
        headers: message.payload.body === undefined ? {} : { 'content-type': 'application/json' },
        body: message.payload.body === undefined ? undefined : JSON.stringify(message.payload.body)
      });
      return result(message.id, { status: response.status, body: await response.text() });
    } catch (error) {
      return fail(message.id, error && error.message ? error.message : 'fetch-failed');
    }
  }
  if (message.type === 'toast') return result(message.id);
  if (message.type === 'workspace-subscribe' || message.type === 'workspace-unsubscribe') return result(message.id);
  return fail(message.id, 'unsupported ' + message.type);
});
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function waitFor(read, ms = 6000) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    try {
      const value = read();
      if (value) return value;
    } catch {}
    await sleep(100);
  }
  return null;
}
frame.addEventListener('load', () => post(ready));
(async () => {
  const out = document.getElementById('out');
  const mark = (m) => { out.textContent += m + '\\n'; };
  try {
    const body = () => frame.contentDocument.body.innerText;
    const has = (value) => body().toLowerCase().includes(value.toLowerCase());
    const byText = (label) => [...frame.contentDocument.querySelectorAll('button')].find((b) => b.textContent === label);
    const need = (value, name) => { if (!value) throw new Error('missing: ' + name); return value; };
    const seen = [];
    const keep = () => { seen.push(body()); };

    mark('start');
    need(await waitFor(() => has('Prefers tea over coffee') && has('Project scope')), 'profile+scope');
    keep();
    mark('profile');
    const tabs = [...frame.contentDocument.querySelectorAll('.tab')];
    need(tabs[1], 'search tab').click();
    const input = need(await waitFor(() => frame.contentDocument.querySelector('input[type=search]')), 'search input');
    input.value = 'tea';
    need(frame.contentDocument.querySelector('button[type=submit]'), 'search submit').click();
    need(await waitFor(() => has('1 match') && frame.contentDocument.querySelector('.row')), 'search result');
    keep();
    need(frame.contentDocument.querySelector('.row'), 'result row').click();
    need(await waitFor(() => has('provenance') && has('still current')), 'detail');
    keep();

    const correct = need(await waitFor(() => byText('Correct…')), 'correct button');
    correct.click();
    const text = need(await waitFor(() => frame.contentDocument.querySelector('textarea')), 'correction textarea');
    text.value = 'Prefers green tea now';
    const proof = need([...frame.contentDocument.querySelectorAll('input')].find((i) => i.placeholder === 'type CORRECT'), 'confirm input');
    proof.value = 'CORRECT';
    proof.dispatchEvent(new Event('input', { bubbles: true }));
    need(byText('Save correction'), 'save button').click();
    need(await waitFor(() => has('Prefers green tea now') && has('history')), 'corrected detail');
    keep();

    const queue = need([...frame.contentDocument.querySelectorAll('.tab')][2], 'queue tab');
    queue.click();
    need(await waitFor(() => has('dreaming') && has('enabled')), 'dreaming');
    const dream = need(await waitFor(() => byText('Run dream now')), 'dream button');
    dream.click();
     need(await waitFor(() => has('Dream queued.') && has('enabled')), 'dream queued');

    out.textContent = seen.join('\\n=== STEP ===\\n') + '\\n=== FINAL ===\\n' + body();
    document.title = 'done';
  } catch (error) {
    out.textContent =
      'ERROR: ' +
      (error && error.stack ? error.stack : error) +
      '\\n\\nPANEL:\\n' +
      frame.contentDocument.body.innerText;
  }
})();
</script></body></html>`;

const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};
const site = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(harness);
    return;
  }
  if (url.pathname.startsWith("/panel/")) {
    const file = resolve(panelRoot, url.pathname.slice("/panel/".length));
    if (
      !file.startsWith(`${panelRoot}/`) ||
      !existsSync(file) ||
      !statSync(file).isFile()
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": `${mime[extname(file)] ?? "application/octet-stream"}; charset=utf-8`,
    });
    res.end(readFileSync(file));
    return;
  }
  const result = await proxy.handle({
    method: req.method ?? "GET",
    path: url.pathname,
    query: url.searchParams,
    ...(req.method === "POST" ? { body: await readJson(req) } : {}),
  });
  json(res, result.status, result.body);
});

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

await new Promise((ready) => site.listen(0, "127.0.0.1", ready));
const origin = `http://127.0.0.1:${site.address().port}`;

function chromium() {
  if (process.env.CHROME && existsSync(process.env.CHROME))
    return process.env.CHROME;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (!existsSync(cache)) return null;
  const dirs = readdirSync(cache)
    .filter((name) => name.startsWith("chromium-"))
    .sort()
    .reverse();
  for (const dir of dirs) {
    for (const binary of ["chrome-linux/chrome", "chrome-linux64/chrome"]) {
      const path = join(cache, dir, binary);
      if (existsSync(path)) return path;
    }
  }
  return null;
}

const chrome = chromium();
if (!chrome) {
  console.error("No Chromium found. Set CHROME=/path/to/chrome.");
  process.exit(2);
}

const stdout = await new Promise((done, fail) => {
  execFile(
    chrome,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--hide-scrollbars",
      "--window-size=480,900",
      "--virtual-time-budget=30000",
      "--dump-dom",
      `${origin}/`,
    ],
    { timeout: 40_000, maxBuffer: 8 * 1024 * 1024 },
    (error, out, err) => {
      if (error && !out) fail(new Error(`${error.message}\n${err}`));
      else done(out);
    },
  );
});

const checks = [
  "Project scope",
  "Prefers tea over coffee",
  "Provenance",
  "still current",
  "ses_demo",
  "1 match",
  "Prefers green tea now",
  "History",
  "Dreaming",
  "enabled",
  "Dream queued.",
  "Learning and dreaming are paused by the provider until",
  "Profile",
  "Search",
  "Queue",
];
const pre = /<pre[^>]*id="out"[^>]*>([\s\S]*?)<\/pre>/.exec(stdout);
const text = (pre ? pre[1] : stdout)
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/&amp;/g, "&");
const lowered = text.toLowerCase();
const missing = checks.filter((item) => !lowered.includes(item.toLowerCase()));
console.log(`chromium: ${chrome}`);
console.log(`page: ${origin}/`);
for (const item of checks)
  console.log(`${missing.includes(item) ? "missing" : "ok"}  ${item}`);
if (missing.length > 0) {
  console.error(
    `\nRendered text (${text.length} chars):\n` +
      JSON.stringify(text.slice(0, 1_500)),
  );
  console.error(`\nDOM head:\n${stdout.slice(0, 1_200)}`);
  console.error(`\npre index: ${stdout.indexOf("<pre")}`);
}

site.close();
worker.close();
opencode.close();
rmSync(home, { recursive: true, force: true });
process.exit(missing.length === 0 ? 0 : 1);
