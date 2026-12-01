# Milestones and verification

Measured December 1, 2026 on Oracle Linux ARM64; Node 22.23.1 for the worker. Synthetic inputs only. See [VALIDATION.md](VALIDATION.md) for the production gates.

| Milestone | What passed | Remaining verification |
| --- | --- | --- |
| Compatibility and source research | Actual live/shared executable was v2.3.2, disk CLI was v2.4.3; OpenChamber 2.8.0. Pinned inspection of five upstream implementations. Isolated v2.3.2 broker and v2.4.3 direct-provider route passed. | The v2.4.3 global broker returned `ModelNotFoundError` for the fixture learner. Verify the operator's real provider, managed/isolated deployment paths and Magic Context coexistence before rollout. |
| Memory core and learning | Leases, retry/backoff, daily caps, idempotency, owner/project isolation, exact source evidence, revisions, forgetting and replay suppression exercised in Vitest. | Large live input diversity, source changes missed during outages, evolving aliases and multilingual prompts need real-world evaluation. |
| Automatic recall | Actual OpenCode hosts admitted a short exam chat, captured it without compaction, sent recall into fresh model requests, supplied the corrected and original dates in the right contexts, and surfaced absent evidence. Neither the extraction prompt nor recalled evidence was written into the primary chat history. | Both chat and extraction responses in this smoke use a local deterministic fixture. These results prove host/data wiring, not the production model's ability to classify the claims or abstain. |
| Retrieval and dreaming | With 10,000 facts, lexical recall@5 **10/10**, expected empty results **5/5**, **0.65 ms** warm p95 over 300 queries after seeding. Local BGE-small English int8 (~34 MiB) loaded in **507 ms** and added one anchored paraphrase match; two embedding queries took **34 ms** total with 10 indexed real vectors. Dream jobs produced validated same-scope review pairs. | The dense timing is not a 10,000-vector measurement. Semantic fall-through intentionally requires a distinctive shared lexical anchor. Dream reviews are advisory; no autonomous semantic merge. |
| Native panel and external clients | Pinned 2.8.0 manifest and request schemas, Chromium panel interactions with a fake host, isolated real worker contract, and actual stdio MCP client. Read-only MCP access denied a forbidden project. | Install/approve the extension in a separate host first. Managed OpenChamber status polling, phone behavior, and the live gateway are unverified. |
| Migration | Dry-run and caps, preserved source identity/timestamps, explicit scope maps, idempotent candidate staging and skip reports. A **320-session synthetic backfill** resumed across closing/reopening SQLite, recovered evidence from the original source and deduplicated replay. Mnemosyne backup schema and canonical export shape verified without logging row values. | No real transcript submitted or real cost measured. Broader episodic or shared legacy rows are inventory-only. Test a sanitized pilot before any large batch. |

## Reproduce

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
node tests/host-smoke.mjs /path/to/opencode-2.3.2
node tests/host-smoke.mjs /path/to/opencode-2.4.3 --direct-provider
node tests/mcp-smoke.mjs
node tests/benchmark.mjs 10000 /path/to/pinned-embedding-model
```

The embedding argument can be omitted. Panel-specific build, Chromium and fixture commands are in [the extension guide](../extension/README.md). The v2.3.2 provider fixture processed the initial turn in approximately **0.48 s** and the correction sequence in **0.06 s**, excluding the normal quiet delay (disabled in smoke). v2.4.3/direct took **0.017 s** and **0.021 s** for the corresponding fixture passes. Those values include only local fixture transport and processing.

## Next rollout gate

With separate approval, configure a learner and consolidation model in an isolated host. First run synthetic primary/learner inference with the actual models, then a small consented and sanitized old-history sample. Compare automatic final answers with and without memory using the same main model, confirm evidence, temporal corrections, no cross-scope leakage and abstention, and measure actual provider cost. Only then consider an approved shadow deployment or Magic Context cutover.
