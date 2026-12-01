# Implementation roadmap

## 0 — Compatibility and design spike
Verify actual OpenCode/OpenChamber versions, SDK hooks/extension transport, provider access without secrets, license of references/dependencies. Create decision record, synthetic test corpus, repo skeleton. Demonstrate event -> local job and recall -> transient context on isolated host. Identify blockers. Do not deploy live.

## 1 — Memory core
Drizzle schema and migrations, scoped CRUD, source/evidence, revisions, deletion/suppression, FTS, atomic queue. Unit tests including time, provenance, concurrency, and redaction. One owner default but explicit scope boundaries.

## 2 — Independent learning
Structured extractor, provider abstraction, mock model tests, deterministic validator, idle/catch-up scheduling, retry/backoff and budgets. Consolidation and compact profile. Run synthetic end-to-end short-session recall and contradiction tests. Build local embedding path after lexical baseline, measure improvements.

## 3 — Host integration
Thin OpenCode V2 plugin, pre-inference automatic hybrid recall, explicit tools, hidden session exclusion, idempotent capture. Test multiple host processes, disabled extension and outage. Native OpenChamber panel + service lifecycle/permissions; MCP read-only first, then confirmed writes. Document manual fallback for external host if SDK differs.

## 4 — Migration and performance
Read-only importers, dry-run inventory, scoped synthetic and sanitized real pilot, checkpoint/dedupe. Evaluate on Oracle ARM64 isolated store, confirm original histories intact. Cost estimate and user approval before entire corpus learning. No full extraction jobs without agreed limits.

## 5 — Cutover
Present reproducible benchmark, failure cases, resource impact, backup/rollback, version compatibility. Obtain approval for any production configuration edits/restarts. Monitor learning lag and fresh recall post-cutover. Keep old system available until validated. Optional skills learning after memory quality proven.

## Definition of done
Working code, lockfile, migrations, tests, documented actual commands, installer or extension build, backup/restore, observable queue, security tests, reproducible evaluation. No placeholder claims. Every phase committed with clear message; record decisions and risks. User controls what is persisted and shared.
