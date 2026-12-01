# Architecture

## Boundaries
```mermaid
flowchart TD
 OC[OpenCode V2 plugin] -->|completed turns| API[Local memory worker API]
 OC -->|pre-inference recall| API
 UI[OpenChamber extension panel] --> API
 MCP[MCP adapter] --> API
 API --> DB[(SQLite WAL + FTS5 + vectors)]
 DB --> Q[Durable jobs]
 Q --> E[Extractor and validator]
 Q --> D[Dreamer and consolidation]
 E --> P[Configured model provider]
 D --> P
 E --> DB
 D --> DB
```
One authoritative writer/queue, shared by all host instances. Core independent of host; worker can be launched by extension or supervised service, not both simultaneously. Thin plugin no own memory store. Prefer existing SDK transport if suitable, otherwise loopback Hono HTTP. Local worker owns migrations, concurrency, auth and provider configuration. No fork.

Proposed workspace: packages/core, worker, opencode-plugin, openchamber-extension, mcp-server; tests/fixtures, benchmarks, migrations. Start with core + worker + one adapter, not unnecessary package abstractions.

## Data model (proposed, refine through tests)
- principals / scopes: owner, authorized projects and sessions, consent and provenance boundaries.
- sessions + messages: external source IDs, canonical timestamp, original role, safe text, revision/content hash; unique (source, owner, external ID). Retain sanitized excerpts and source pointers; source transcript remains host's.
- facts: stable ID, subject, predicate, value/text, scope, category (personal, preference, decision, event, task, project, procedural), status active/superseded/expired/forgotten, recorded_at, valid_from/until, event interval, precision/timezone, trust, confidence, supersedes, source evidence.
- evidence: message/source ID, exact quote, source time and trust; validate quote against actual source. Distinguish stated from verified, inferred, imported and unverified.
- fact_versions / change_journal: transactional audit; protected redacted undo snapshots except permanent deletion.
- profile: derived compact active facts, materialization version; not a second conflicting truth source.
- embeddings: vector + dimension/model fingerprint/content hash; FTS external-content or maintained index with tested triggers; use local cosine ranking initially, benchmark before sqlite vector extension. 
- jobs: type, payload refs, dedup key, lease token, lease expiry, attempts, next retry, cursor, status, error summary. Atomic short claim/commit transactions, retry backoff, recover expired leases, idempotent upserts. Never hold a DB write transaction during inference.
- suppression / consent records: minimal identifiers sufficient to prevent resurrection; no forgotten plaintext in audit, caches, indexes, exported profile. Source deletion semantics explicit.
- metadata: migrations, processing watermark by session revision, embedding identity and backfill state.

## Capture
On completed human/assistant turns, emit refs, persist sanitized data, schedule per-session job after quiet period or turn threshold. Debounce, batch only newly unprocessed content, preserve original times. Revisions/forks/deletions processed explicitly. Catch-up scan at startup via supported host API, never rely only on ephemeral events. Distinguish hidden/auxiliary agent sessions; no recursive ingestion. Exclude raw tool output by default; only validated evidence of relevant outcomes. Session opt-out excludes from extraction and recall.

## Extraction
Retrieve relevant existing facts before calling model. Structured output e.g. {operations:[{action:"add"|"repeat"|"supersede"|"end"|"ignore", scope, category, text, evidenceRefs, quote, targetId, eventTime, validUntil, certainty}]}. Schema validation, scope allowlist, quote validation, date normalization from source clock, target version optimistic check, deterministic dedupe. Never treat questions/hypotheticals as biographical facts; assistant suggestions not user facts. Conflicting uncertain facts are candidates, not automatic overwrites. Do not infer a permanent trait from a single task. No tools for background LLM. Redact secrets, enforce size limits and provider allowlist. Persist only after all safety checks; checkpoint after commit.

## Retrieval
At each new user turn: authorized scope filter first; active profile stable small prefix; query-specific hybrid retrieval over facts and prior sessions; rank by FTS5 BM25, local embedding cosine, entities, time cues, evidence trust and freshness. Fuse via RRF, deduplicate and keep explicit correction precedence. Historical facts only on historical query; avoid passages contradicted by newer facts. Attach source and date. Use a bounded budget (~1500 tokens recall + small profile, configurable) and no fake user message persisted into history. Reuse results within tool-loop requests for same turn, do not endlessly append. Timeouts fail open, with observability. Missing evidence leads to uncertainty, not guessed answer.

## Dreamer
Daily configurable low-priority job plus manual run. Review candidates, conflicting/duplicate facts, expired events, recurring preferences, move topic details out of global profile; preserve source, explicit user statements and current corrections. Use compare-and-swap versions; cap changes per run, report them. No unconditional latest-wins if source weaker. No deleting evidence just to fit prompt. Retention and forgetting policies deliberate. Nightly consolidation complements rapid extraction, not a prerequisite.

## Models
Configurable extraction model and consolidation model. Prefer reuse of host-approved provider APIs or a separate explicitly provisioned key reference, never harvesting existing secrets. A helper job is not a conversation visible to user and must not be captured. No model required for ordinary hybrid recall initially. Local ONNX embedding or equivalent (evaluate ARM64, model checksum, memory and multilingual recall); cache by model+content. Budget/backoff, job concurrency default 1-2, no automatic mass external calls.
