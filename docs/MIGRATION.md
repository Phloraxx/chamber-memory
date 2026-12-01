# Migration and current context

Historical observations from earlier work, not live guarantees. Target Oracle ARM64 Linux VM (~23 GiB usable RAM, 52 GiB free disk at last check), OpenCode 2.3.2, OpenChamber 2.8.0, Magic Context 0.49.93, provider identifier fireworks-ai/auto (Nexus Auto). Verify current versions/resources without reading credentials. OpenChamber managed host and shared OpenCode service can coexist. Existing MCP gateway. Keep services active until explicit approved cutover.

## Prior migration findings
- Original OpenCode session snapshot: 298 sessions, 291 with searchable text; 7 empty/unindexable. Native Magic Context indexing was performed using its installed reader/indexing functions, not manual row inserts.
- 23,268 message positions processed, 4,452 new FTS entries, no errors.
- Mnemosyne historical backups (personal and shared) contain working/episodic memories, derived facts/instructions/preferences, timelines, canonical versions, gists and annotations. 3,541 records imported through host session import into 11 archived sessions, separated by original scope. 470 overlapping legacy source IDs deduplicated.
- At verification: 309 sessions, 8,318 FTS entries, 52 active native project memories, 0 native global profile memories. Original 298 IDs intact and database integrity passed. Later counts can change.
- Native ctx_search in fresh session did NOT recover imported archive evidence. Code inspection: raw FTS limited to current session, cross-session compartments/memories require extraction/embedding. Indexing alone is not recall.
- 15 active canonical Mnemosyne facts had earlier been migrated through native ctx_memory (13 home, 2 IEEE); bridge profile exists. No need to import duplicate facts as current truth.
- Old Mnemosyne stopped and backups retained. No automatic history compaction or full global profile creation completed.

## Source locations (local target only)
Resolve from operator-approved HOME; never copy contents into GitHub. OpenCode store ~/.local/share/opencode/opencode.db; Magic Context ~/.local/share/cortexkit/magic-context/context.db; older rollback under ~/magic-context-cutover-20261129/rollback/ (mnemosyne.db, mnemosyne-shared.db, canonical-facts.json, opencode.db); full-backfill/ contains manifests and import logs. Verify paths exist and ownership. Existing logs may contain private data; emit only aggregate metrics.

## Import procedure
1. Read-only inventory and schema/version check; establish owner and allowed scope, identify imported synthetic archives. Create independent test store and encrypted/permission-restricted backup where appropriate.
2. Use supported OpenCode export/SDK first, native read-only adapter only if necessary, never modify source. Import original timestamps and stable source/message IDs. Skip internal helper/synthetic injection and duplicate records. Preserve source hash and cursor; distinguish already-imported Mnemo archives vs original Mnemo source; choose authoritative source and dedupe, do not process both blindly.
3. Import Mnemo working/episodic/derived historical evidence in correct scope, canonical active facts as candidates after validation; preserve superseded/validity dates, trust, owner and labels. Unverified notes and shared/session-private material must not become global user facts. Some records are historical summaries not full chats.
4. Run bounded pilot with synthetic fixtures then opt-in sanitized real-history sample. Explicitly review provider data exposure, scope and budget before batch model extraction. Estimate tokens, enforce caps, rate limit and checkpoint. Prioritize user-authored evidence, skip redundant gists/annotations when source exists; retain searchable historical evidence. Record eligible/skipped/processed/failed counts.
5. Validate actual fresh-chat cross-session retrieval, corrections, dates, provenance, and migration idempotency. A raw index is insufficient. No guessing exam dates without evidence.
6. Shadow-mode test with existing Magic Context. Only approved cutover; avoid competing memory injection/learning. If keeping MC for compaction, test configuration and interactions; don't promise compatibility. Rollback disable new extension/plugin, keep original data and services intact.

## Safety
Do not open/print credentials, contact external models with entire private archive indiscriminately, restart live services, or archive user-private data in this repository. Never manipulate source databases to force native memories. Keep source material off repo and test with sanitized synthetic facts.
