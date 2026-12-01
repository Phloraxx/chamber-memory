# Chamber Memory

Private design workspace — implementation not started. Goal: a self-hosted, ChatGPT-like personal memory layer for ordinary conversations AND coding work, distributed through OpenChamber/OpenCode, with reusable core and MCP access.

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

Dusk's observable design is a reference, not code to copy. Its license is noncommercial; use independently authored code and document dependency licenses.

Production remains unchanged until a benchmark passes and cutover is approved.
