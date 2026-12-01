# Chamber Memory

Self-hosted personal memory for ordinary conversations, academic work and software projects. An independent worker learns from finished OpenCode turns and brings relevant evidence into new conversations before the primary model runs. It keeps one SQLite store and one durable queue.

**Status:** runnable, tested with isolated hosts and synthetic conversations. Production installation, a real-model quality comparison and historical backfill are separate rollout gates.

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm test
pnpm build
node tests/host-smoke.mjs /path/to/opencode
```

- [Run and configure the worker, plugin, panel and MCP](docs/OPERATIONS.md)
- [Measured results and rollout gates](docs/MILESTONES.md)
- [Dry-run and import historical sources](docs/IMPORT-USAGE.md)

## Read in order
- [AGENTS.md](AGENTS.md): binding implementation guardrails.
- [Product brief](docs/PRODUCT.md): requirements, non-goals, user experience.
- [Architecture](docs/ARCHITECTURE.md): boundaries, data model, extraction, recall, dreaming.
- [Integration](docs/INTEGRATION.md): OpenCode 2 and OpenChamber extension, MCP, provider routing.
- [Migration](docs/MIGRATION.md): existing installation and archive inventory; safe import plan.
- [Validation](docs/VALIDATION.md): acceptance tests, evaluation gates.
- [Implementation roadmap](docs/ROADMAP.md).
- [Research references](docs/REFERENCES.md).
- [Pinned upstream implementation research](docs/UPSTREAM-RESEARCH.md).
- [Installed OpenChamber compatibility](docs/OPENCHAMBER-COMPAT.md).
- [Worker prompt](WORKER_PROMPT.md): handoff to implementation agent.

## Decisions
TypeScript, SQLite/WAL + Drizzle, FTS5, optional offline embeddings and one writer. The supervised worker owns persistence. The OpenCode plugin captures and recalls; the OpenChamber extension proxies management calls; the MCP adapter provides read-only search and history. See [DECISIONS.md](docs/DECISIONS.md) for the reasons and exact compatibility evidence.

Dusk's observable design is a reference, not code to copy. Its license is noncommercial; use independently authored code and document dependency licenses.

Production remains unchanged until a benchmark passes and cutover is approved.
