# Product brief

## Problem
The user wants general-purpose personal continuity, not just coding-project continuity. Existing Magic Context works for long-session compression, but old raw history search is scoped to the current session and native global profile formation is not immediate. Even a fully indexed archive can fail to answer a personal question in a fresh conversation. A static profile alone cannot capture changing dates, project status and past discussions.

## Goal
A self-hosted memory experience inspired by ChatGPT's dreaming and Dusk's documented capture/recall pipeline. Separate background inference reads finished conversations independently of primary agent and updates durable memories. Relevant facts AND original conversation excerpts arrive before inference automatically; explicit MCP lookup remains available. User should not have to say remember or prompt a search first.

## Experience
1. User mentions an exam date in a short chat; no manual memory command. Background processing captures dated event with quoted evidence, provenance and scope.
2. Fresh unrelated chat retrieves it automatically when relevant. If missing, assistant distinguishes unknown from known.
3. User corrects the date; newer confirmed value supersedes old while history remains searchable by time.
4. Completed events no longer appear as upcoming. A genuine one-off request does not become a permanent preference.
5. Personal profile follows user across their authorized projects; project facts remain scoped. Separate users never share private memory by default.
6. Management panel: search active/historical, sources, edit/confirm, forget with suppression, undo ordinary updates (not deletion), job queue, last learning/recall, errors and model usage; opt-out per session; manual import and consolidate.

## Requirements
- OpenCode 2 + OpenChamber first; MCP clients next.
- Automatic capture after completed turns, configurable ~2 min quiet / 6 turns, periodic catch-up and crash-safe queue.
- Independent configurable extraction and consolidation model through an approved provider; inexpensive local embeddings.
- No dependence on current context-window pressure.
- Stable profile + query-specific retrieval + time-aware history, bounded token budgets.
- Idempotent import from all eligible historical OpenCode sessions and Mnemosyne records; preserve source identity, chronology, trust and ownership. Backfill is not synonymous with learning.
- Single-user self-hosted default; extensible identity/scoping, no premature SaaS complexity.
- Fast fail-open conversational path and visible background failures.
- Keep skills/procedural learning separate; optional later phase.

## Non-goals
No full autonomous agent framework, UI rewrite, alternate chat harness, context compression implementation, distributed database, vector DB service, training/fine-tuning, or automatic execution of remembered instructions. No claim of equivalence to proprietary ChatGPT internals. No guaranteed perfect recall.
