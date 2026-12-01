# Chamber Memory — OpenChamber extension

A native OpenChamber 2.8.0 panel plus a tiny, private service proxy in front of
the separately supervised memory worker.

```
OpenChamber (browser/desktop/phone)
  └─ panel iframe ──serviceRequest──► extension service (on demand, ephemeral port)
                                         └──► http://127.0.0.1:4771  (supervised worker)
  └─ Work Status section ──GET /status──► extension service
```

**This package never starts, stops or supervises the worker.** The worker is an
independent process (see the repository README) bound to `127.0.0.1:4771`. The
extension service is spawned by OpenChamber only while a panel or the status
section needs it, and is idle-stopped by the host afterwards. It holds no state.

## Install

1. Settings → Extensions → install this folder (or a zip of it). A local folder
   is the development loop; a zip/git install is copied into OpenChamber's data
   directory.
2. Approve the two requested grants:
   - **Local service** — the proxy process.
   - **OpenCode read access** — the service reads one thing: the open session's
     real OpenCode `projectID` (`GET /api/session/<id>`). This is required because
     OpenChamber's own project ids are `path_<base64url(directory)>`, a different
     namespace from the ids the OpenCode plugin sends to the worker. If you decline
     this grant the whole extension cannot start (OpenChamber approves all
     requested grants together); the panel otherwise shows **Personal scope only**
     rather than silently searching the wrong namespace.
3. Open **Memory** on the rail. The Work Status section “Memory” appears in the
   chat's status panel and on the phone without an extra opt-in.

VS Code loads no extensions. Isolated-space sessions get no panel.

## Provision the admin token (required for every action)

The worker only accepts writes with its admin token. The extension must never
receive that token through the environment, a panel field, or URL — so the
operator places it in a 0600 file in their own config directory:

```sh
install -d -m 700 ~/.config/chamber-memory
printf '%s\n' '{"token":"<CHAMBER_MEMORY_ADMIN_TOKEN>"}' > ~/.config/chamber-memory/extension.json
chmod 600 ~/.config/chamber-memory/extension.json
```

Requirements enforced by the service, fail-closed:

- regular file, not a symlink;
- owned by the user OpenChamber runs as;
- mode `0600` or stricter (any group/world bit fails);
- at most 1 KiB, valid JSON, exactly one key: `{"token": "..."}`;
- token matches `[A-Za-z0-9_-]{32,}` (the worker's own shape).

The file is re-read per request, so rotating the worker token is just rewriting
this file. If the file is missing or unusable, the service still becomes ready,
the status section explains what is wrong, and read/write routes answer
`503 not-provisioned` with a reason — never a token.

Why a file instead of host-managed secret settings: an OpenChamber
`contributes.integration` block requires an `oauth`/`token`/`host` auth entry
and adds a `network` grant, and its settings card is designed for remote
services. A 0600 operator file is explicit, local, and keeps the extension's
approval list to `service` + `opencode`.

## Routes

The service is the only thing the panel can talk to. It exposes these fixed
routes; there is no pass-through path, method or URL.

| Route            | Method | Worker call                              | Notes                                                                                                             |
| ---------------- | ------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `/api/health`    | GET    | `GET /health` (probe)                    | `{ready, provisioned, reason?, worker}`; never the token                                                          |
| `/api/project`   | GET    | `GET /api/session/<id>` (OpenCode role)  | `?session=`; returns `{project, source}` or `{project: null, reason}`; works without the admin token              |
| `/api/profile`   | GET    | `GET /v1/profile`                        | standing personal facts                                                                                           |
| `/api/recall`    | POST   | `POST /v1/recall`                        | strict input: `text` (1–2000), `mode` current/history/upcoming, optional `asOf` (ISO ms), `limit` 1–15, `project` |
| `/api/facts/:id` | GET    | `GET /v1/facts/:id`                      | optional `?project=`; provenance + history                                                                        |
| `/api/status`    | GET    | `GET /v1/status`                         | grouped job counts                                                                                                |
| `/api/forget`    | POST   | `POST /v1/forget`                        | requires `{id: uuid, project?, confirm: true}`; admin                                                             |
| `/api/correct`   | POST   | `POST /v1/correct`                       | `{id, project?, text (5–500), eventDate? (YYYY-MM-DD, event facts only), confirm: true}`; admin; `409 stale`      |
| `/api/opt-out`   | POST   | `POST /v1/opt-out`                       | `{session}` only; source is fixed to `opencode`; admin                                                            |
| `/api/dreams`    | GET    | `GET /v1/dreams?project=`                | `{enabled, reviews}`; admin                                                                                       |
| `/api/dreams`    | POST   | `POST /v1/dreams`                        | no body; `202 {queued}`; `409 dreaming-disabled`                                                                  |
| `/status`        | GET    | `/v1/status` + `/v1/profile` + `/health` | host-drawn Work Status view                                                                                       |
| `/status`        | POST   | —                                        | only `{id: "refresh"}`                                                                                            |

Error mapping: worker `401`/`403` → `502 admin-token-rejected`; `400` →
`400 invalid-request`; `404` → `404 not-found`; `409` on correction → `409 stale`,
on dreams → `409 dreaming-disabled`; timeout, network failure, oversized or
unparseable answer → `502 worker-unavailable`. Upstream bodies are never echoed.

Every request, including `/health`, must carry OpenChamber's per-spawn
`OPENCHAMBER_SERVICE_TOKEN` as `Authorization: Bearer …`. The admin token is
only ever placed in the upstream `Authorization` header.

## What the panel does

- **Profile** — the worker's standing personal facts, with category, scope and a
  one-line provenance hint.
- **Search** — current/history/upcoming recall. The open session's real OpenCode
  project id comes from `/api/project`; without it the panel says **Personal scope
  only** instead of guessing.
- **Detail** — fact text, key, scope, validity window, recorded time, quoted
  evidence (quote, time, session, message) and older versions from history.
- **Correct** — a new version with typed `CORRECT` confirmation and an optional
  event date (event facts only). The worker keeps the prior version and evidence;
  a stale edit answers `409` and the panel says to reload.
- **Forget** — typed `FORGET` confirmation, then the admin forget route. This
  deletes the fact, its versions, its evidence and blocks re-learning of the same
  topic/turns (worker behaviour).
- **Queue** — worker/token state, job groups, an opt-out for the open session
  (two-step confirmation), and dreaming: `enabled`, recent review pairs, and
  **Run dream now** (`202` queued, `409` when the worker has no dream model).

The panel never invents a route: dreaming and correction exist in the worker API
and are wired here; anything the worker does not expose stays out of the UI.

## Development

```sh
bun extension/scripts/build.mjs             # bundle panel/src/main.js → panel/main.js
bunx openchamber-guest-check                # inside extension/, host install checks
node extension/scripts/browser-check.mjs    # isolated Chromium proof (stub worker/OpenCode)
pnpm build && node extension/scripts/worker-fixture-check.mjs  # real worker on 4771, temp DB
```

Tests (repository dev dependencies, no network):

```sh
pnpm vitest run tests/extension
```

- manifest parses on the installed 2.8.0 SDK and requests only `service` + `opencode`;
- every installed entry file exists and the panel is a classic IIFE;
- token provisioning fails closed on permissions, symlinks, shape and ownership;
- every proxy route validates input, fixes the opt-out source, requires forget and
  correction confirmation, maps `409` for stale/dreaming-disabled, and never echoes
  the token;
- `/api/project` returns the real OpenCode project id and falls back explicitly;
- the status view passes the host's `guestStatusViewSchema`;
- the service entry enforces the host bearer, body caps and its fixed routes;
- the panel runs profile → project scope → search → detail/provenance → correction
  (with history) → queue/dreaming in Chromium.

`extension/scripts/worker-fixture-check.mjs` refuses to run if 4771 is occupied, so
it can never touch the supervised worker. It starts `dist/worker/main.js` on a
temporary database, seeds one fact, and checks profile/status/dreams/project plus a
real correction that keeps the prior version and adds manual evidence.

`OPENCHAMBER_SDK=/path/to/@openchamber/sdk` overrides SDK discovery for the build
and tests. `CHROME=/path/to/chrome` overrides the browser used by the check.

## Operational notes

- The worker must be running for any data route; the panel and status section
  report `worker down` otherwise.
- The proxy opens no listener of its own beyond the host-allocated ephemeral
  port, and no second worker is ever launched.
- Removing the extension removes the proxy; the worker and its database are
  unaffected. The token file is operator-owned and is not touched.
- The panel stores no tokens and no fact data outside the worker; there is no
  extension storage use at all.
