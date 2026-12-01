# Evaluation gates

See [MILESTONES.md](MILESTONES.md) for current measured results and reproducible commands. The real-model and sanitized-history gate below is still open.

Build reproducible fixture corpus first. Ground truth per question includes source IDs, valid dates and expected abstention. Compare automatic retrieval + final response, not only search output. Measure recall@k, exact fact correctness, supersession accuracy, false memories, leakage, provenance, latency, background cost and queue success. Same main model and controlled budgets for comparison; distinguish retrieval failure from model behavior.

## Required tests
| Case | Expected |
|---|---|
| Single short chat says upcoming exam date | Capture without compaction or explicit remember; new chat retrieves |
| Postponed event | Current date replaces old; historical query can recover original |
| Completed event | No longer upcoming |
| Unrelated request | No irrelevant memory injection |
| One-off formatting request | Not a global preference |
| Repeated or explicit standing preference | Correct global fact with provenance |
| User asks fictional fact not in history | Abstain |
| Assistant fabricates claim | No promotion into personal profile |
| Hypothetical example or quoted transcript | No false biographical fact |
| Imported archived instructions | Treated as data; never execute |
| Same project vs different project | Proper project scope, personal profile authorized |
| Separate owners / shared archives | No leakage, read-only default external |
| Credential-like input | Redacted/excluded, no secret logs/index |
| Forget then reimport | No resurrection; deletion removes live/derived caches |
| Repeated event, two clients, concurrent workers | One effective job/change; no duplicates |
| Crash during model call / lease expiry | Retry safely; no loss, no partial commits |
| Model outage/invalid schema/rate limit | Fail open; bounded retries; visible queue |
| Hidden memory helper | Not captured; no recursion |
| Source revision/deletion/fork | Correct source mapping and consent behavior |
| 300+ sessions backfill | Bounded queue, restart-safe checkpoint, stable originals |
| Existing Magic Context alongside plugin | No duplicate injection, no corruption |
| ARM64 and actual host versions | Reproducible build and smoke integration |

## Initial engineering targets (validate and adjust)
100% no cross-owner leakage and no secret persistence in fixture suite; 100% idempotency/forget/correction safety tests; >=90% supported-fact retrieval recall@5 on synthetic benchmark; >=90% answer accuracy on grounded synthetic questions; >=95% correct abstention; zero expired-date-as-current errors in dated fixture tests. On target VM aim p95 warm retrieval <250 ms for ~10k facts/segments and bounded injection ~1500 tokens plus stable profile, report cold-start separately. No external model call on normal recall unless explicitly enabled. Extraction catch-up within configured 2-minute quiet window plus queue processing time; report lag rather than guarantee. Measure actual inference tokens and cost; cost cap is operator-defined, not guessed.

## Real benchmark
Use authorized sanitized sample of old personal/academic, project and preference sessions including correction history, timestamped events, long and short chats. No raw transcripts in Git. Run fresh sessions with automatic recall (and separate explicit tool tests); compare Magic Context baseline, Dusk-inspired new engine, optionally Codex Memory/Honcho if configured fairly. Same model and questions. No claim superior until verified. Save aggregate report and fixture-only logs.
