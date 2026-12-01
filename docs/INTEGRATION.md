# Host integration and transport

## Verified upstream design direction (not yet verified locally)
OpenChamber SDK documents extension-managed local services, panels, transcript permissions, session event subscription and contributes.opencodePlugin. Current OpenCode V2 docs describe session context hooks before model dispatch, prompt admission hooks, and event subscription. SDK current main may differ from installed version. Discover exact APIs on target version; pin minimal supported release. Do not invent hook names or assume OpenChamber owns all OpenCode processes.

## OpenCode plugin
- Observe lifecycle/idle/completed-turn events through documented SDK; durable catch-up handles missed event and startup.
- Use V2 context hook for primary model requests only; inspect host semantics before implementation. Inject bounded, clearly delimited untrusted retrieved facts as model-only context. Do not persist injected text as user-authored history; exclude it from extraction. Respect other plugins and prompt cache.
- Explicit memory tools (search, remember, correct, forget, status). Prefer typed worker client; avoid blocking model dispatch on extraction. Distinct namespace.
- Test shared OpenCode service, OpenChamber-managed process, standalone CLI, parallel sessions, child sessions and fork; never double-capture. Isolated spaces may not receive managed plugins; report coverage.
- For inference use a documented provider call or isolated transient generation when available; explicit provider config fallback. No shell/tool access; prevent helper recursion. Do not assume every configured provider works.

## OpenChamber extension
Manifest, versioned SDK panel, local worker lifecycle and data directory, approved service/session permissions, contributes.opencodePlugin where supported. On shared/external host, document supported manual registration if needed. UI: profile, facts (current/history), evidence, correction/forget, learning controls, import progress, pending/retry jobs, diagnostics, usage. Mobile-friendly. Auth via SDK-approved host channel. No credential export.

## MCP
MCP is an access adapter, not automatic capture. Offer read-only memory.search(query, timeRange, scopes, limit), memory.get(id), memory.history(id), memory.status; write tools memory.remember, memory.correct, memory.forget (explicit confirmation for destructive or ambiguous operations), optional ingest of explicitly authorized turns with source IDs. Owner resolved from authenticated transport, never caller-provided scope alone. MCP gateway adapter is optional and only registered after security tests/approval. Expose least privilege, read-only default for external clients; no secrets in URLs or logs. No direct DB sharing across processes. Local stdio or authenticated streamable HTTP as supported by host; do not assume OpenChamber MCP is itself a plugin host.

## API contracts (proposed)
POST /v1/turns, POST /v1/recall, GET /v1/facts, GET /v1/facts/:id/history, POST /v1/facts, PATCH /v1/facts/:id, POST /v1/forget, GET /v1/status, POST /v1/jobs/import, POST /v1/jobs/consolidate. Versioned JSON schemas, authentication, limits, idempotency, scopes. Admin-only import/consolidation. API returns source IDs, timestamps, status, evidence, relevance; no raw secret material. Health endpoint non-sensitive.

## Compatibility spike first
Obtain current versions and public SDK package metadata read-only; inspect event and extension examples. Implement throwaway isolated proof: completed turn -> queue, context hook -> transient recall, one worker with multiple host clients, panel -> scoped status. Record exact versions/commands and failures. No production restart.
