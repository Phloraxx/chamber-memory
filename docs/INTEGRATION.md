# Host integration and transport

## Verified compatibility

The shared OpenCode server was running 2.3.2 while the executable installed on disk was 2.4.3. The native plugin was compiled against the 2.3.2 SDK and exercised in both isolated hosts. OpenChamber 2.8.0 is the panel target. See [OPENCHAMBER-COMPAT.md](OPENCHAMBER-COMPAT.md) for exact extension evidence and [DECISIONS.md](DECISIONS.md) for the generation broker difference. The supervised loopback worker is the only process with SQLite access.

## OpenCode plugin
- Observe lifecycle/idle/completed-turn events through documented SDK; durable catch-up handles missed event and startup.
- The V2 `context` hook inserts bounded evidence in the outgoing user content. It never changes persisted history or captures injected text. The `prompt` hook signs original admission; the completed-suffix scanner validates this marker before submitting user text.
- `chamber_memory_search` is scoped to the active session. The panel handles corrections, forgetting and job controls. Only local recall waits on model dispatch, with a short fail-open timeout.
- Test shared OpenCode service, OpenChamber-managed process, standalone CLI, parallel sessions, child sessions and fork; never double-capture. Isolated spaces may not receive managed plugins; report coverage.
- For inference use a documented provider call or isolated transient generation when available; explicit provider config fallback. No shell/tool access; prevent helper recursion. Do not assume every configured provider works.

## OpenChamber extension
The manifest supplies a native panel and status section. A host-managed proxy checks permissions and forwards a fixed list of worker routes with its separate server-side token. Project ID resolution uses the host OpenCode role's session metadata. The panel provides profile, current/historical/upcoming search, provenance, correction, forgetting, queue status, session opt-out and dream review. Worker startup and plugin registration are independent of extension installation, including on shared/external OpenCode. See [OPERATIONS.md](OPERATIONS.md) and the [extension guide](../extension/README.md).

## MCP
The local stdio adapter exposes `memory_search`, `memory_history` (including the requested fact) and `memory_status`. The worker maps the read token to its owner and by default the personal scope. No admin or writer token is passed to MCP. This is compatible with gateways that start local stdio backends; registration in the live gateway is an operator step after approval.

## Worker API

Versioned request validation and authority checks live in `src/worker/api.ts`. `/v1/turns`, `/v1/recall`, `/v1/facts/:id`, `/v1/profile` and `/v1/status` cover capture and query. Admin routes cover correction, forgetting, opt-out, dream jobs and unverified candidate staging. The only unauthenticated endpoint is `/health`.

## Verification

See [MILESTONES.md](MILESTONES.md) for isolated smoke tests, measured recall and outstanding rollout gates.
