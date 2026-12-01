# Historical import usage and limits

Bounded, auditable import for existing history. **Dry-run is the default.** A live run requires explicit per-run approval and caps, and only enqueues eligible **user-authored OpenCode turns** on the local worker. It never writes to OpenCode, Magic Context, Mnemosyne, or any original database.

Implementation: `src/import/`. Tests: `tests/import.test.ts` (synthetic fixtures only).

## What this path does

| Input | Result |
| --- | --- |
| OpenCode 2.3.2 session export (`SessionTransferData`) | Normalized to the `Turn` contract (`src/core/contracts.ts`), scoped, deduped, bounded; optionally queued via `src/core/client.ts` → `POST /v1/turns` |
| Mnemosyne rollback `canonical-facts.json` | Normalized to strict **unverified candidate** requests, explicitly owner/scope-mapped, bounded; optionally submitted via `src/core/client.ts` → `POST /v1/import/candidate` |
| Mnemosyne schema/count metadata | Classified table inventory (derived / evidence / operational / unclassified); advisory only |
| Mnemosyne candidate metadata | Auditable candidates list with `promotion: "forbidden"`; never enqueued |

It does **not**: read Mnemosyne rows, infer facts, write facts directly, bypass the worker, call a model provider, or promote anything into recall. Queued OpenCode turns become ordinary learning jobs; canonical facts become unverified candidates. Extraction may produce no facts.

## Source schema (pinned)

OpenCode 2.3.2, `@opencode/client` 2.3.2 (`MIT`), extracted package at `/tmp/opencode/chamber-research/opencode-client-2.3.2`; schema in `dist/promise/generated/types.d.ts`:

- Export API: `client.experimental.session.export({ sessionID, sanitize? })` → `SessionTransferData = { info: SessionInfo; messages: SessionMessageInfo[] }`. `sanitize: true` is available in the public API; this importer still applies its own gate to every message.
- `SessionInfo` used here: `id`, `projectID`, `parentID?`, `metadata?`, `time.created` (epoch ms).
- `SessionMessageUser` used here: `{ id, type: "user", time: { created: number }, text: string, files?, agents?, skills? }`.
- Completion signal: an `assistant` message with `time.completed`, `finish: "stop"`, and no `error`.
- `time.created` is normalized to UTC ISO-8601 with milliseconds (`instant` in the contracts).

Accepted file shapes: the bare `SessionTransferData`, `{ "data": SessionTransferData }`, or our convenience `{ "sessions": [SessionTransferData, …] }` (max 50).

## Scope mapping is explicit

Every `info.projectID` must be mapped in the `--scopes` JSON. Nothing is guessed:

```json
{
  "proj_alpha": "alpha-site",
  "proj_notes": "personal",
  "proj_secret": "skip"
}
```

- a project id → `Turn.project`
- `"personal"` → no project
- `"skip"` → excluded
- missing key → skipped as `unmapped-scope`

`"personal"`, `"skip"`, and `"global"` are reserved and cannot be project ids.

## What is admitted

The same admission gate as live capture (`eligibleText`) applies, plus:

- only `type: "user"` messages, and only those completed by a normal assistant stop;
- text trimmed, 1–12,000 characters;
- no files/agents/skills attachments;
- no secrets, instruction-like text, hypotheticals/examples/role-play (rejected, never partially redacted);
- plausible timestamps (2000-01-01 through now + 1 day);
- duplicate `(session, message)` IDs within a run are dropped;
- child sessions (`parentID`), `metadata.chamberMemory === false`, `metadata.automationID`, and `metadata["openchamber.ownWork"]` sessions are excluded;
- caps: `--max-turns` (default 500, hard 5,000) and `--max-sessions` (default 20, hard 50). Requested values above the hard limit are clamped. Planned turns are submitted in source-time order within each batch; submit older batches first when testing corrections.

Skipped rows are recorded in the ledger with a stable reason: `not-user`, `session-excluded`, `unmapped-scope`, `scope-excluded`, `invalid-scope`, `invalid-record`, `invalid-time`, `empty-text`, `too-long`, `attachments`, `ineligible-text`, `uncompleted-turn`, `duplicate`, `cap-reached`, `session-cap-reached`, `ledger-overflow`.

## Commands

Build once (`pnpm build`), then:

```bash
# Dry run: normalize, scope, dedupe, cap, report. No network.
node dist/import/cli.js \
  --export /path/to/session.json \
  --scopes /path/to/scopes.json \
  --report /home/you/private/chamber-import/report.json

# Live run: explicit approval + caps. Token comes from the environment.
CHAMBER_MEMORY_URL=http://127.0.0.1:4771 \
CHAMBER_MEMORY_TOKEN=... \
node dist/import/cli.js \
  --export /path/to/session.json \
  --scopes /path/to/scopes.json \
  --execute --approve --max-turns 100 --max-chars 200000 \
  --report /home/you/private/chamber-import/report.json

# Mnemosyne metadata only: inventory and advisory candidates. Never executes.
node dist/import/cli.js \
  --mnemosyne-catalog /home/you/private/mnemosyne-catalog.json \
  --mnemosyne-candidates /home/you/private/mnemosyne-candidates.json \
  --report /home/you/private/chamber-import/report.json

# Canonical-facts rollback import: dry run, metadata report only.
node dist/import/cli.js \
  --canonical-facts /path/to/rollback/canonical-facts.json \
  --owner-scopes /home/you/private/owner-scopes.json \
  --report /home/you/private/chamber-import/canonical-report.json

# Submit as unverified candidates (admin token; no provider calls).
CHAMBER_MEMORY_URL=http://127.0.0.1:4771 \
CHAMBER_MEMORY_ADMIN_TOKEN=... \
node dist/import/cli.js \
  --canonical-facts /path/to/rollback/canonical-facts.json \
  --owner-scopes /home/you/private/owner-scopes.json \
  --execute --approve --max-candidates 100 --max-chars 200000 \
  --report /home/you/private/chamber-import/canonical-report.json
```

Live runs require **both** `--approve` and caps, plus `--report` for an auditable artifact: `--max-turns`/`--max-chars` for OpenCode turns, `--max-candidates`/`--max-chars` for canonical candidates. Without approval the run exits 2 with `approval-required`; caps above the hard limits are refused; a plan above the approved caps is refused **before any request**. Sends are sequential and stop on the first failure (`stopped: "failure"`); already-sent items are reported. Turns use `CHAMBER_MEMORY_TOKEN`; canonical candidates use `CHAMBER_MEMORY_ADMIN_TOKEN`.

Dry-run prints a JSON summary (counts, skip reasons, first 10 skipped IDs) to stdout. It never prints turn text. The full ledger is in `--report`. Passing `--mnemosyne-candidates` also requires `--report`, so the candidates list always lands in an operator-private artifact.

## Report and privacy

The report is operator-private and refuses to be written inside the repository. The target directory must already be private (mode `0700`); the file is written `0600`. It contains:

- source/session/message IDs, timestamps, mapped scope;
- per-turn character count and SHA-256 text hash — **never text**;
- canonical candidate metadata (owner, original ID/version, scope/project, category, timestamps, length, hash) — **never candidate body text**;
- the full skip ledger and `byReason` counts;
- effective caps, submission results (if live), and warnings.

Because only hashes are kept, the report is auditable for coverage and dedupe but cannot reconstruct content. Keep it outside the repo and back it up only if your retention policy allows storing source identifiers.

## Mnemosyne: inventory and candidates only

The importer never opens a Mnemosyne database. Supply a metadata-only catalog produced read-only by the operator, e.g.:

```sql
SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name;
PRAGMA table_info('canonical_facts'); -- names/types only
```

Catalog shape:

```json
{ "tables": [ { "name": "canonical_facts", "columns": ["id", "name"], "rows": 3 } ] }
```

Classification follows the schema inventory of the authorized backup metadata (no row content):

- **derived** (candidate-only, promotion forbidden): `canonical_facts`, `facts`, `consolidated_facts`, `memoria_facts`, `memoria_timelines`, `memoria_instructions`, `memoria_preferences`, `memoria_kg`, `memoria_persona`, `gists`, `annotations`, `triples`, `conflicts`, `consolidation_log`, …
- **evidence** (evidence-only, promotion forbidden): `working_memory`, `episodic_memory`, `memories`, `scratchpad`, `media_moments`, `media_assets`
- **operational** (ignored): `memory_events`, `memory_audit_events`, `memory_validations`, `memory_embeddings`, `graph_edges`, `fts_*`, `vec_*`, `sqlite_*`
- **unclassified** (candidate-only, promotion forbidden)

Candidate metadata is strict and content-free: `{ "table", "sourceId", "kind?", "scope?", "trustTier?", "timestamp?", "validFrom?", "validUntil?", "sourceMemoryId?" }`. Any content field (`content`, `text`, `value`, `body`, `object`, `summary_preview`, `instruction`, `preference`, `quote`, …) is refused with `candidate-content-refused`. Every candidate is marked `promotion: "forbidden"`; neither derived facts nor evidence records are converted to Turns or user assertions.

## Canonical facts rollback: unverified candidates

`--canonical-facts` reads the Mnemosyne rollback `canonical-facts.json` directly: a top-level array of objects with `body, category, confidence, created_at, id, name, owner_id, source, valid_from, valid_until, version, writer_home, writer_id`. The rollback file was inspected read-only for shape only (types and timestamp format classes, no values): `id`/`version` are numeric, timestamps are naive `YYYY-MM-DD HH:MM:SS` UTC strings, and `valid_until` may be null. Numeric or string `id`/`version` are both accepted and stringified.

Normalization is deliberately narrow:

- `body` → `text` (trimmed, 5–2,000 chars); `category` → `category`; `id`/`version` → strings.
- `name`, `confidence`, `source`, `writer_home`, `writer_id` are validated by type but **not transmitted** — the endpoint contract has no fields for them.
- `eligibleText` is applied to `text`; secrets, instructions, hypotheticals and examples are rejected, never partially redacted.
- Duplicate `originalId`+`version` pairs are skipped locally; the worker deduplicates by owner, archive, original ID and version.
- Caps: default 500 candidates, hard 5,000; file ≤ 5,000 records; `--max-chars` also bounds submitted text.

**Owner and scope are explicit.** `--owner-scopes` must map every `owner_id`, with no defaults:

```json
{
  "owner_local": { "scope": "personal" },
  "owner_ieee": { "scope": "project", "project": "ieee" }
}
```

- unknown owner → `unmapped-owner`;
- shared-looking owner (`shared`, `team-shared`, …) that is unmapped → `shared-owner-unknown`;
- shared-looking owner mapped to personal → `shared-owner-rejected`;
- project scope without a valid project id → `invalid-owner-map` / `owner-scope-invalid`.

**Timestamps.** `created_at` must include a time; naive timestamps are treated as UTC (SQLite `CURRENT_TIMESTAMP`) and normalized to `…Z` with milliseconds. `valid_from`/`valid_until` accept date-only or datetime; date-only bounds expand to `T00:00:00.000Z` and `T23:59:59.999Z` respectively. An invalid or descending validity window is skipped as `invalid-validity`.

### Endpoint contract

Submitted only with `--execute --approve`, the admin token, and caps:

```http
POST /v1/import/candidate
Authorization: Bearer $CHAMBER_MEMORY_ADMIN_TOKEN
Content-Type: application/json

{
  "archive": "mnemosyne",
  "originalId": "1",
  "version": "1",
  "scope": "project",
  "project": "ieee",
  "category": "preference",
  "text": "…",
  "sourceTime": "2026-11-20T10:00:00.000Z",
  "validFrom": "2026-11-20T10:00:00.000Z",
  "validUntil": "2026-12-01T23:59:59.999Z"   // optional
}
```

The request is strict (no extra fields). The client expects `200` with `{ "accepted": true }`, or `{ "accepted": false }` for a duplicate; `{ "deduplicated": true }` is also understood. The worker stores these as **unverified candidates**; this importer never calls a provider, never creates facts directly, and never promotes candidates into recall, profile or current truth.

Dry-run report content: type/format verification, candidate metadata (IDs, version, owner, scope, category, timestamps, length, hash), and the skip ledger. Candidate `text` is never written to the report or stdout. Canonical runs always require `--report`.

## Working and episodic evidence from a static Mnemosyne backup

Use a trusted offline SQLite backup with both legacy tables and no nonempty WAL. The reader opens it in SQLite immutable/read-only mode, scans at most 5,000 rows, and only reads the original row ID, capped content, timestamp/creation time and optional validity end. The original ID is namespaced as `<archive-id>/<table>/<id>`; use the same archive ID for retries, and a different ID for an unrelated source. The backup metadata does not prove which rows were authored by the user. A distinct private quarantine project is mandatory; the import never enqueues evidence for learning or promotes it into search, chat, profile or MCP.

```sh
node dist/import/cli.js \
  --mnemosyne-evidence-db "$BACKUP_DB" \
  --legacy-archive-id personal-rollback \
  --legacy-project legacy-quarantine \
  --report "$PRIVATE_REPORT_DIR/legacy-dry-run.json"
```

The report uses `source: "mnemosyne-evidence"` and the same candidate report section as the canonical importer. For an explicitly approved staging batch, add `--execute --approve --max-candidates <cap> --max-chars <cap>` and configure the loopback worker admin token. The report directory must already be private. Review scope and candidate counts before executing; use the private quarantine project when listing staged candidates. Any shared backup requires separate authorization. This adapter does not reconstruct original conversations from working/episodic notes.

## Honest limitations

1. **Other Mnemosyne tables remain inventory-only.** Gists, graph records, generic `memories`, media and operational rows are not evidence of user authorship; there is no automatic promotion from any legacy table.
2. **Canonical candidates stay unverified.** `canonical-facts.json` bodies become unverified candidates. Review them with the admin-only `GET /v1/import/candidates` (optional `project`), and remove a staged version with `POST /v1/import/drop-candidate` (`id`, optional `project`, `confirm: true`). An operator can stage other authorized archives through the same candidate API using `archive: "authorized"` and source-stable IDs; the CLI mapping above is specific to Mnemosyne. Candidates are unavailable to chat, profile, learning and MCP.
3. **User turns only.** Assistant text, tool output, attachments, summaries and synthetic/system messages are not learned from. Long or secret-bearing turns are dropped, not truncated or redacted.
4. **No model-cost estimate.** Caps bound what is enqueued or submitted, not what the worker later spends on extraction. Run a small synthetic pilot first, then a sanitized real sample, and watch worker usage. Canonical candidate submission itself makes no provider calls.
5. **No local checkpoint.** Re-running is safe because `MemoryStore.enqueue` derives the job ID from `(owner, source, session, message)` and drops duplicates, and the candidate endpoint is required to dedupe on `originalId`+`version`; there is no resume cursor, so the same plan is re-sent up to the caps.
6. **Partial live runs are possible.** A failure stops the run; inputs accepted before it are already stored. The report says exactly which were sent.
7. **Timezone fidelity is instant-only.** Naive rollback timestamps become UTC instants; the original local wall-clock timezone is not preserved. Date-only validity bounds are expanded to the start/end of the UTC day as documented.
8. **Fork/rewind semantics are not reconstructed.** Each session’s messages are read as exported; duplicate content across forks is only deduped by `(session, message)`.
9. **Scope is owner/project-level.** There is no per-record scope override beyond the explicit owner map.

## Verification

```bash
pnpm exec vitest run tests/import.test.ts
pnpm exec tsc --noEmit
pnpm exec biome check src/import tests/import.test.ts
```

The test suite uses synthetic fixtures only and covers OpenCode normalization, scope mapping, admission/skip reasons, caps, approval/cap refusals, no-network dry runs, report privacy (no text, repo refusal, `0600`), Mnemosyne promotion refusal, canonical-fact type verification, owner/shared rejection, UTC normalization, candidate dedupe/caps, and the admin submission path.
