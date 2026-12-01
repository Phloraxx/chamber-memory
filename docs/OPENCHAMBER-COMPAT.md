# OpenChamber 2.8.0 compatibility

Evidence for the extension in `extension/` and the decision it encodes. Read from
the installed host and SDK, not upstream docs alone.

- Host `@openchamber/web` **2.8.0** (`~/.nvm/versions/node/v24.22.3/lib/node_modules/@openchamber/web`),
  Node **v24.22.3**, requires `opencode >=2.2.4`.
- SDK `@openchamber/sdk` **2.8.0** (`API.md`, `GUEST_SERVICES.md`, `DOCUMENTATION.md`, `dist/*`).
- Live host observed read-only: `openchamber serve` on 127.0.0.1:3130 and its
  managed OpenCode; no service restarted, no config changed, no credentials read.
- Probes: manifest parse + `openchamber-guest-check`; 38 isolated tests in
  `tests/extension`; Chromium panel run in `extension/scripts/browser-check.mjs`
  (stub worker + stub OpenCode, temp 0600 token file); 12 real-worker checks in
  `extension/scripts/worker-fixture-check.mjs` (temp DB on 4771, refuses if busy).

## Decision

**Supervised worker + private ephemeral panel proxy.**

- The memory worker is an independent, separately supervised process bound to
  `127.0.0.1:4771`. It owns SQLite, the queue and all learning. The extension
  never starts, stops or supervises it.
- The OpenChamber extension contributes a **stateless service** that the host
  spawns on demand and idle-stops, plus a panel and a host-drawn status section.
  The service is only a fixed-route, authenticated proxy.
- The service does **not** set `keepRunning`, `schedule`, `sessionEvents`,
  `opencodePlugin`, `instructions`, or `integration`. Its only role is
  `provides: ["opencode"]`, used for one read: the open session's real OpenCode
  `projectID` (see the namespace note below). A service that held the database
  would tie memory availability to OpenChamber's lifetime; this design keeps one
  writer independent of any host.

Superseded earlier recommendation: the first draft proposed the extension service
*be* the worker with `keepRunning: true`, plus `sessionEvents` capture and
`provides: ["opencode"]` backfill. That would make the worker a guest of
OpenChamber, complicate crash/restart ownership, and duplicate capture already
belonging to the supervised worker and the OpenCode plugin. Those contributions
are deliberately absent here.

## Host contracts this implementation relies on

All verified in the 2.8.0 build (`build/server/lib/guests/*`, `.../opencode/*`).

### Service spawn and lifetime

- The host spawns `process.execPath` with `ELECTRON_RUN_AS_NODE=1`, `cwd` = the
  package root, binds **127.0.0.1 on an ephemeral port**, and generates a fresh
  `OPENCHAMBER_SERVICE_TOKEN` per spawn. The panel never sees the port or token.
- Service env is scrubbed: PATH, HOME, temp and locale only. No provider keys.
- Every request, **including `/health`**, must send `Authorization: Bearer
  <OPENCHAMBER_SERVICE_TOKEN>`; the host polls `/health` for 15 s before `ready`.
- Requests through `serviceRequest` are capped at **64 000** body chars,
  **8 MB** response and **20 s**; the panel calls short routes and the service
  keeps its own upstream deadline at 2.5 s.
- Without `keepRunning`, the host stops the service after **10 idle minutes**
  (in-flight requests are tracked). The next panel/status call starts it again.
  Our provisioning and worker health are re-read on each start — no state is
  assumed.
- One service process per extension id per host; a lock inside the worker (not
  here) is what protects the database from a second writer.

### Status section (host-drawn)

`contributes.statusSection.source` makes the host poll `GET <path>` (here
`/status`, every 5 000 ms) only while the section is shown and expanded, and draw
the answer itself. Control activations `POST {id, value}` to the same path. The
view is validated by `guestStatusViewSchema` (`.strict()`, ≤16 rows, unique ids,
note text ≤300). A test parses our generated view with the installed schema.
The section works on the phone with no `mobile` opt-in; the panel needs
`panel.mobile: true`.

### Panel sandbox

- The panel is an iframe with an opaque origin: no network except declared
  `origins`, no ESM (classic IIFE only), no `getUserMedia`, and CSP-locked
  scripts/styles. Everything therefore goes through `host.serviceRequest`.
- `panel/main.js` is built as an IIFE (68.3 KiB) from `panel/src/main.js` with
  Bun and the installed SDK, and the build script compiles the artifact to catch
  syntax errors. The panel uses only `connectHost` and `applyHostReady`; controls
  are hand-built with host tokens (`--oc-*`), so themes follow without the kit.
- The service requests `provides: ["opencode"]` for one read only: resolving the
  open session's OpenCode project id. OpenChamber approves all requested grants
  together, so declining it disables the extension; the panel otherwise shows an
  explicit **Personal scope only** indicator rather than using the wrong id.

### Project id namespace (verified from shipped code, not production equality)

- OpenChamber project ids are built by `createProjectIdFromPath` as
  `path_<base64url(normalized directory)>` (`build/server/lib/projects/project-id.js`).
- OpenCode's `Project.ID` is its own branded string (`@opencode/schema` 2.3.2
  `project-id.js`), with the global project literally `"global"`; the OpenCode
  plugin stores `ctx.location.project.id`, and a session carries `projectID` of the
  same type (`client/.../types.d.ts`, `Session`).
- They are different namespaces; matching OpenChamber's `path_...` id against the
  worker's project scope would silently return nothing. The extension therefore
  reads `GET /api/session/<id>` through the read-only OpenCode role and uses
  `body.data.projectID`. A test asserts the resolved id is not a `path_` id, and a
  real-worker fixture confirms the wiring end to end.

### Provisioning the admin token

The worker accepts admin writes only with its admin token. Two host options were
checked:

1. `contributes.integration.settings` with a `secret: true` field. The schema
   (`dist/parse.js:93-100`) requires an `oauth`, `token` or `host` block, which
   also adds a `network` grant and a settings card meant for remote services.
2. A **0600 operator file**, read by the service, never by the panel.

This extension uses (2): `~/.config/chamber-memory/extension.json` (or
`$XDG_CONFIG_HOME/chamber-memory/extension.json`) containing
`{"token":"<admin token>"}`. Fail-closed checks: regular file (no symlink),
owned by the service uid, mode `0600` or stricter, ≤1 KiB, valid JSON, exactly
one key, token shape `[A-Za-z0-9_-]{32,}`. It is re-read per request, so rotation
does not require a restart. Missing or unusable provisioning answers
`503 not-provisioned` with a reason and does not stop readiness.

### Route policy

Ten fixed routes: `/api/health`, `/api/project`, `/api/profile`, `/api/recall`,
`/api/facts/:id`, `/api/status`, `/api/forget`, `/api/correct`, `/api/opt-out`,
`/api/dreams`, plus `/status` for the host-drawn view. No arbitrary URL, host, path
or method is accepted; the worker origin is the constant
`http://127.0.0.1:4771`, and only the session-id read goes to the OpenCode
loopback from `OPENCHAMBER_OPENCODE_URL`. Recall input is validated field by
field; forget and correction require `confirm: true`; correction text is 5–500
characters (the worker's own bound) and its optional date must be a real calendar
day; opt-out source is fixed to `opencode`. Worker `401`/`403` become
`502 admin-token-rejected`, `409` becomes `stale` for correction and
`dreaming-disabled` for dreams; upstream bodies are never echoed and neither token
ever appears in a response.

## Why the worker is not a service in this package

- `service.keepRunning` ties the process to OpenChamber start/stop and gives it a
  supervised restart loop (15 s checks, 5 s→5 min backoff). Useful for a bridge,
  wrong for the single writer: memory would be unavailable whenever OpenChamber
  is, and a host crash leaves the service running until the next host start reaps
  it — exactly the double-owner window a separate supervised worker avoids.
- `sessionEvents` is at-most-once with no persistence (events during downtime are
  lost; failed delivery backs off 30 s), so it is a trigger at best, not a ledger.
- `provides: ["opencode"]` is used solely to resolve the session's project id; the
  broader allowlist (`/message`, `/api/event`, …) is not called. Capture and recall
  remain owned by the supervised worker and the OpenCode plugin.
- Keeping the worker outside the guest lifecycle also means extension disable,
  pause or uninstall cannot delete or strand memory (host uninstall deletes
  `guest-data/{id}` and `guest-storage/{id}.json`).

## Worker-side notes (out of scope for this package)

- Service/worker envs carry no provider keys; `host.generate` is panel-only. The
  worker therefore needs its own provider setting for extraction, which is why
  the worker's own admin/API config lives with the worker, not here.
- `node:sqlite` on the service runtime (Node v24.22.3, ABI 137) provides SQLite
  3.54.1 with FTS5, avoiding a native addon; `drizzle-orm` 0.45.4 has no
  `node-sqlite` driver export, so `sqlite-proxy` is the integration point. This
  is a worker decision, recorded for the runtime it will actually use.
- The OpenCode plugin (`src/opencode/plugin.ts`) is delivered by the host's
  managed OpenCode config, not by this extension; its delivery modes are `file`
  (managed, reloads in seconds), `restart`, `none` (external loopback; add to
  global config) and `remote` (unsupported).

## Verified here, not verified live

Verified:

- manifest parses on 2.8.0 and requests exactly `["service","opencode"]`;
- `openchamber-guest-check` says “Package is ready to add in Settings → Extensions”;
- every declared entry file exists; panel bundle is a classic compilable script;
- token provisioning fails closed (mode, symlink, ownership, shape);
- all proxy routes validate input and map failures without echoing the token;
- `/api/project` returns the real OpenCode id and never a `path_` id, with an
  explicit fallback reason when the role/session is unavailable;
- status view passes the host schema;
- service entry enforces the host bearer, 64 KB cap, JSON errors and fixed routes;
- Chromium: fake host + stub worker/OpenCode load the panel, resolve project scope,
  list profile, search, open detail with provenance, save a correction (history
  shown) and queue a dream;
- real worker (temp DB, 4771): profile/status/dreams/project read, a real correction
  that keeps the prior version and adds manual evidence, and a queued dream.

Not verified (needs a live host, deliberately not touched):

- install/approval inside a running OpenChamber, and the host-drawn status
  section polling with the real `serviceRequest` transport;
- phone layout, and the idle stop/start of this service under a real host;
- token rotation while the service is running (file is re-read per request, but
  the live path was not exercised).

## Sources

- SDK: `API.md` (§status sections, panel CSP, service hooks), `GUEST_SERVICES.md`
  (spawn, env, health, idle/keepRunning, data dir, session events, opencode role),
  `DOCUMENTATION.md` (plugin delivery, status source), `dist/parse.js`,
  `dist/status-view-schemas.js`, `dist/manifest.d.ts`.
- Host build: `lib/guests/{service,service-lifetime,storage,persist,routes,opencode-plugin}.js`,
  `lib/opencode/{managed-config-file,instance-dir}.js`,
  `lib/guests/opencode-provider/index.js`, `build/server/runtime.js`.
- This repository: `extension/`, `tests/extension/`, `src/worker/api.ts`,
  `src/opencode/plugin.ts`.
