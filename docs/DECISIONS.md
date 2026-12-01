# Decision log

Accepted initial product direction (subject to evidence):
- Independent core, single local worker, native adapters; no fork.
- SQLite/WAL, Drizzle, FTS5, lightweight local embeddings; no PostgreSQL/Redis.
- Capture on completed turns plus idle debounce and durable catch-up; no dependency on compaction.
- Evidence-backed structured model proposals and deterministic writes, correction and scope control.
- Global user profile and automatic cross-session recall as first-class features, historical provenance and temporal validity.
- OpenChamber extension distribution and MCP adapter; external clients read-only initially.
- Independent implementation inspired by Dusk, no noncommercial code copy.
- Staged evaluation and migration, no production changes until approval.

Open decisions: actual SDK versions, packaging/worker ownership lifecycle, authorized provider calling method, embedding model and fallback, scope taxonomy, API authentication scheme, retention/forget source semantics, budget and production cutover. Record reason, alternatives, tests and date when resolved.
