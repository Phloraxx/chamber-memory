# Chamber Memory

Self-hosted personal memory layer for ordinary conversations and coding work, built for OpenChamber and OpenCode with a reusable SQLite core and MCP access.

**Status:** Core implementation (SQLite/WAL + Drizzle store, FTS5 + optional local BGE-small embeddings, background extraction/consolidation worker, OpenCode plugin, OpenChamber extension, and read-only MCP adapter) is implemented on the [`feat/memory-foundation`](https://github.com/Phloraxx/chamber-memory/tree/feat/memory-foundation) branch and tested against synthetic fixtures and isolated OpenCode hosts; `main` currently holds the design specification and handoff documentation.

## Read in order
- [AGENTS.md](AGENTS.md): binding implementation guardrails.
- [Product brief](docs/PRODUCT.md): requirements, non-goals, user experience.
- [Architecture](docs/ARCHITECTURE.md): boundaries, data model, extraction, recall, dreaming.
- [Integration](docs/INTEGRATION.md): OpenCode 2 and OpenChamber extension, MCP, provider routing.
- [Migration](docs/MIGRATION.md): existing installation and archive inventory; safe import plan.
- [Validation](docs/VALIDATION.md): acceptance tests, evaluation gates.
- [Implementation roadmap](docs/ROADMAP.md).
- [Research references](docs/REFERENCES.md).
- [Worker prompt](WORKER_PROMPT.md): handoff to implementation agent.

## Decisions
TypeScript, SQLite/WAL + Drizzle, FTS5 and local embeddings, one durable job queue and one writer authority. A small extension-managed worker owns persistence; an OpenCode plugin supplies automatic capture and recall; an OpenChamber panel exposes management; MCP exposes explicit access. Hono is a proposed local transport, not a mandatory extra server if the SDK's existing service transport suffices. No PostgreSQL, Redis, remote vector DB, fork, or compulsory cloud service.

Dusk's observable design is a reference, not code to copy. Its license is noncommercial; this repository uses independently authored code.

See [`feat/memory-foundation`](https://github.com/Phloraxx/chamber-memory/tree/feat/memory-foundation) for the runnable TypeScript implementation, migrations, tests, and rollout documentation.
