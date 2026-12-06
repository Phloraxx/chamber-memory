import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import {
  type ArchiveCandidate,
  archiveCandidate,
  type BriefQuery,
  briefQuery,
  eligibleText,
  proposals,
  type Query,
  query,
  type Turn,
  turn,
} from "./contracts.js";
import {
  archiveCandidates,
  dreamProgress,
  evidence,
  facts,
  jobs,
  modelUsage,
  reviews,
  suppressions,
} from "./schema.js";

export type Fact = typeof facts.$inferSelect;
export type Evidence = Omit<typeof evidence.$inferSelect, "fact">;
export type Memory = Omit<Fact, "owner"> & { evidence: Evidence[] };
export type BriefEntry = {
  session: string;
  source: string;
  scope: string;
  time: string;
  summary: string;
};
type Job = typeof jobs.$inferSelect;
export type Claim = Job & { lease: string; payload: string };
type DreamWindow = { anchors: Fact[]; candidates: Fact[]; nextCursor: number };
type DreamPair = {
  first: string;
  second: string;
  kind: "duplicate" | "contradiction";
};
function exactDuplicate(a: Fact, b: Fact) {
  return (
    a.owner === b.owner &&
    a.scope === b.scope &&
    a.category === b.category &&
    a.text === b.text &&
    a.eventDate === b.eventDate &&
    a.standing === b.standing
  );
}
const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const now = () => new Date().toISOString();
const digest = (...keys: string[]) =>
  createHash("sha256").update(JSON.stringify(keys)).digest("hex");
const projectScope = (project?: string) =>
  project ? `project:${project}` : "personal";
const stop = new Set(
  "a about after am an and are as at be been before called can correct could date did do does event for from had has have how i in is it me my named new next of on or our prefer previously scheduled tell than that the then this to upcoming used was were what when where which who will with would you your".split(
    " ",
  ),
);
const generic = new Set(
  "appointment assessment exam meeting password preference project test task".split(
    " ",
  ),
);
const explicitPreference =
  /\b(?:i (?:always |generally |usually )?(?:prefer|like|dislike|favor)|please always|by default|going forward|from now on)\b/iu;
const oneOff =
  /\b(?:for (?:just )?this (?:reply|answer|message|task)|this time only|only this time)\b/iu;

export function searchTerms(input: string): string[] {
  return [
    ...new Set(
      (
        input
          .normalize("NFKC")
          .toLowerCase()
          .match(/[\p{L}\p{N}]+/gu) ?? []
      ).filter(
        (word) => word.length > 1 && word.length < 40 && !stop.has(word),
      ),
    ),
  ].slice(0, 20);
}

export class MemoryStore {
  private readonly sqlite: Database.Database;
  private readonly db;

  constructor(path: string) {
    if (path !== ":memory:") {
      const dir = dirname(path);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (statSync(dir).mode & 0o077)
        throw new Error("Use a private database directory (mode 0700)");
    }
    this.sqlite = new Database(path);
    this.sqlite.pragma("journal_mode = WAL");
    this.sqlite.pragma("foreign_keys = ON");
    this.sqlite.pragma("secure_delete = ON");
    this.sqlite.pragma("busy_timeout = 1000");
    this.db = drizzle(this.sqlite);
    migrate(this.db, { migrationsFolder: migrations });
  }

  close() {
    this.sqlite.close();
  }

  enqueue(owner: string, input: Turn, quietMs = 120_000, clock = Date.now()) {
    const parsed = turn.parse(input);
    const id = digest(
      "turn",
      owner,
      parsed.source,
      parsed.session,
      parsed.message,
    );
    const session = digest("session", owner, parsed.source, parsed.session);
    if (!eligibleText(parsed.text)) return false;
    return this.db.transaction(
      (tx) => {
        if (
          [id, session].some((key) =>
            tx
              .select()
              .from(suppressions)
              .where(eq(suppressions.id, key))
              .get(),
          )
        )
          return false;
        const inserted = tx
          .insert(jobs)
          .values({
            id,
            owner,
            session,
            kind: "learn",
            payload: JSON.stringify(parsed),
            status: "pending",
            attempts: 0,
            available: clock + quietMs,
          })
          .onConflictDoNothing()
          .run();
        if (!inserted.changes) return false;
        const pending = and(
          eq(jobs.session, session),
          eq(jobs.status, "pending"),
          eq(jobs.attempts, 0),
          isNull(jobs.error),
        );
        const { count } = tx
          .select({ count: sql<number>`count(*)` })
          .from(jobs)
          .where(pending)
          .get() ?? { count: 0 };
        tx.update(jobs)
          .set({ available: count >= 6 ? clock : clock + quietMs })
          .where(pending)
          .run();
        return true;
      },
      { behavior: "immediate" },
    );
  }

  claim(clock = Date.now(), leaseMs = 90_000): Claim | undefined {
    const lease = randomUUID();
    const claim = this.sqlite.transaction(() => {
      this.sqlite
        .prepare(`
        UPDATE jobs SET status = 'failed', lease = NULL, expires = NULL, error = 'lease-expired'
        WHERE status = 'running' AND expires <= ? AND attempts >= 4
      `)
        .run(clock);
      return this.sqlite
        .prepare(`
      UPDATE jobs SET status = 'running', lease = @lease, expires = @expires, attempts = attempts + 1
      WHERE id = (
        SELECT candidate.id FROM jobs AS candidate
        WHERE (candidate.status = 'pending' AND candidate.available <= @clock OR candidate.status = 'running' AND candidate.expires <= @clock)
          AND NOT EXISTS (SELECT 1 FROM jobs WHERE status = 'running' AND expires > @clock)
          AND NOT EXISTS (
            SELECT 1 FROM jobs WHERE status = 'pending' AND available > @clock AND error = 'provider-rate-limit'
          )
          AND NOT EXISTS (
            SELECT 1 FROM jobs AS prior WHERE prior.session = candidate.session AND prior.session != ''
              AND prior.rowid < candidate.rowid AND prior.status IN ('pending', 'running')
          )
        ORDER BY candidate.available, candidate.rowid LIMIT 1
      )
      RETURNING *
      `)
        .get({ lease, expires: clock + leaseMs, clock }) as Claim | undefined;
    });
    return claim.immediate();
  }

  fail(claim: Claim, reason: string, clock = Date.now()) {
    const retry = claim.attempts < 4;
    this.db
      .update(jobs)
      .set({
        status: retry ? "pending" : "failed",
        lease: null,
        expires: null,
        error: reason,
        available: clock + Math.min(60_000, 1_000 * 2 ** claim.attempts),
      })
      .where(and(eq(jobs.id, claim.id), eq(jobs.lease, claim.lease)))
      .run();
  }

  deferProvider(
    claim: Claim,
    reservedAt: number,
    retryAt?: number,
    clock = Date.now(),
  ) {
    const available = Math.min(
      clock + 86_400_000,
      Math.max(clock + 30_000, retryAt ?? clock + 300_000),
    );
    this.db.transaction(
      (tx) => {
        const parked = tx
          .update(jobs)
          .set({
            status: "pending",
            lease: null,
            expires: null,
            available,
            error: "provider-rate-limit",
            attempts: Math.max(0, claim.attempts - 1),
          })
          .where(and(eq(jobs.id, claim.id), eq(jobs.lease, claim.lease)))
          .run();
        if (!parked.changes) return;
        const day = new Date(reservedAt).toISOString().slice(0, 10);
        tx.update(modelUsage)
          .set({ calls: sql`max(0, ${modelUsage.calls} - 1)` })
          .where(
            eq(
              modelUsage.id,
              digest("model-usage", claim.owner, day, claim.kind),
            ),
          )
          .run();
      },
      { behavior: "immediate" },
    );
  }

  providerRetryAt(clock = Date.now()) {
    const row = this.sqlite
      .prepare(`
      SELECT MIN(available) AS available FROM jobs
      WHERE status = 'pending' AND available > ? AND error = 'provider-rate-limit'
    `)
      .get(clock) as { available: number | null };
    return row.available === null
      ? null
      : new Date(row.available).toISOString();
  }

  reserveModelCall(claim: Claim, limit: number, clock = Date.now()) {
    const today = new Date(clock).toISOString().slice(0, 10);
    const id = digest("model-usage", claim.owner, today, claim.kind);
    return this.db.transaction(
      (tx) => {
        const live = tx.select().from(jobs).where(eq(jobs.id, claim.id)).get();
        if (
          live?.status !== "running" ||
          live.lease !== claim.lease ||
          !live.expires ||
          live.expires <= clock
        )
          return false;
        const used = tx
          .select()
          .from(modelUsage)
          .where(eq(modelUsage.id, id))
          .get();
        if ((used?.calls ?? 0) >= limit) {
          const nextDay = Date.parse(`${today}T00:00:00.000Z`) + 86_400_000;
          tx.update(jobs)
            .set({
              status: "pending",
              available: nextDay,
              attempts: claim.attempts - 1,
              lease: null,
              expires: null,
              error: "daily-budget",
            })
            .where(eq(jobs.id, claim.id))
            .run();
          return false;
        }
        tx.insert(modelUsage)
          .values({
            id,
            owner: claim.owner,
            day: today,
            kind: claim.kind,
            calls: 1,
          })
          .onConflictDoUpdate({
            target: modelUsage.id,
            set: { calls: sql`${modelUsage.calls} + 1` },
          })
          .run();
        return true;
      },
      { behavior: "immediate" },
    );
  }

  modelCalls(owner: string) {
    return this.db
      .select({ kind: modelUsage.kind, calls: modelUsage.calls })
      .from(modelUsage)
      .where(
        and(
          eq(modelUsage.owner, owner),
          eq(modelUsage.day, now().slice(0, 10)),
        ),
      )
      .all();
  }

  stageCandidate(owner: string, input: ArchiveCandidate) {
    const candidate = archiveCandidate.parse(input);
    if (!eligibleText(candidate.text)) return false;
    const id = digest(
      "archive",
      owner,
      candidate.archive,
      candidate.originalId,
      candidate.version,
    );
    return this.db.transaction(
      (tx) => {
        if (tx.select().from(suppressions).where(eq(suppressions.id, id)).get())
          return false;
        return Boolean(
          tx
            .insert(archiveCandidates)
            .values({
              ...candidate,
              id,
              owner,
              scope: projectScope(candidate.project),
            })
            .onConflictDoNothing()
            .run().changes,
        );
      },
      { behavior: "immediate" },
    );
  }

  importCuratedFact(
    owner: string,
    input: {
      scope: "personal" | "project";
      project?: string;
      key: string;
      category: "personal" | "preference" | "event" | "project" | "decision";
      text: string;
      standing?: boolean;
      validFrom: string;
      recordedAt?: string;
      source: string;
      session: string;
      message: string;
      quote: string;
    },
  ): "inserted" | "deduplicated" | "rejected" {
    const text = input.text.trim().slice(0, 2_000);
    const quote = input.quote.trim().slice(0, 1_000);
    if (
      text.length < 5 ||
      quote.length < 5 ||
      !eligibleText(text) ||
      !eligibleText(quote)
    ) {
      return "rejected";
    }
    if (input.scope === "project" && !input.project) return "rejected";
    const resolvedScope =
      input.scope === "project" ? projectScope(input.project) : "personal";
    const topicKey = digest("topic", owner, resolvedScope, input.key);
    const turnId = digest(
      "turn",
      owner,
      input.source,
      input.session,
      input.message,
    );
    const recordedAt = input.recordedAt ?? now();
    return this.db.transaction(
      (tx) => {
        if (
          [topicKey, turnId].some((id) =>
            tx.select().from(suppressions).where(eq(suppressions.id, id)).get(),
          )
        ) {
          return "rejected" as const;
        }
        const existing = tx
          .select()
          .from(facts)
          .where(
            and(
              eq(facts.owner, owner),
              eq(facts.scope, resolvedScope),
              eq(facts.key, input.key),
              isNull(facts.validUntil),
            ),
          )
          .get();
        if (existing) {
          return "deduplicated" as const;
        }
        const factId = randomUUID();
        tx.insert(facts)
          .values({
            id: factId,
            owner,
            scope: resolvedScope,
            key: input.key,
            category: input.category,
            text,
            eventDate: null,
            standing:
              resolvedScope === "personal" &&
              Boolean(input.standing) &&
              input.category === "preference",
            validFrom: input.validFrom,
            recordedAt,
            supersedes: null,
          })
          .run();
        tx.insert(evidence)
          .values({
            fact: factId,
            source: input.source,
            session: input.session,
            message: input.message,
            time: input.validFrom,
            quote,
          })
          .onConflictDoNothing()
          .run();
        return "inserted" as const;
      },
      { behavior: "immediate" },
    );
  }

  staged(owner: string, project?: string) {
    return this.db
      .select()
      .from(archiveCandidates)
      .where(
        and(
          eq(archiveCandidates.owner, owner),
          sql`${archiveCandidates.scope} IN ('personal', ${projectScope(project)})`,
        ),
      )
      .orderBy(desc(archiveCandidates.sourceTime), asc(archiveCandidates.id))
      .limit(100)
      .all()
      .map(({ owner: _owner, ...candidate }) => ({
        ...candidate,
        trust: "unverified" as const,
      }));
  }

  dropCandidate(owner: string, id: string, project?: string) {
    return this.db.transaction(
      (tx) => {
        const rows = tx
          .delete(archiveCandidates)
          .where(
            and(
              eq(archiveCandidates.id, id),
              eq(archiveCandidates.owner, owner),
              sql`${archiveCandidates.scope} IN ('personal', ${projectScope(project)})`,
            ),
          )
          .run();
        if (rows.changes)
          tx.insert(suppressions).values({ id }).onConflictDoNothing().run();
        return Boolean(rows.changes);
      },
      { behavior: "immediate" },
    );
  }

  fact(
    owner: string,
    id: string,
    project?: string,
    consolidateAt?: string,
  ): Memory | undefined {
    const row = this.db.select().from(facts).where(eq(facts.id, id)).get();
    if (
      !row ||
      row.owner !== owner ||
      (row.scope !== "personal" && row.scope !== projectScope(project))
    )
      return;
    return this.withEvidence(row, consolidateAt);
  }

  history(owner: string, id: string, project?: string): Memory[] {
    const root = this.fact(owner, id, project);
    if (!root) return [];
    return this.db
      .select()
      .from(facts)
      .where(
        and(
          eq(facts.owner, owner),
          eq(facts.scope, root.scope),
          eq(facts.key, root.key),
        ),
      )
      .orderBy(desc(facts.validFrom))
      .all()
      .map((row) => this.withEvidence(row));
  }

  private consolidatedIds(root: string): string[] {
    const linked = this.sqlite
      .prepare(`
      SELECT 1 FROM dream_reviews WHERE (first = ? OR second = ?) AND kind = 'consolidated' LIMIT 1
    `)
      .get(root, root);
    if (!linked) return [root];
    const rows = this.sqlite
      .prepare(`
      WITH RECURSIVE linked(id) AS (
        VALUES (?)
        UNION
        SELECT CASE WHEN r.first = linked.id THEN r.second ELSE r.first END
        FROM linked JOIN dream_reviews r ON r.first = linked.id OR r.second = linked.id
        WHERE r.kind = 'consolidated'
      )
      SELECT linked.id FROM linked JOIN facts AS f ON f.id = linked.id
      JOIN facts AS root ON root.id = ? AND root.owner = f.owner AND root.scope = f.scope
    `)
      .all(root, root) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  private currentConsolidatedRows(root: Fact | Memory) {
    return this.consolidatedIds(root.id).flatMap((id) => {
      if (id === root.id) return [];
      const row = this.db.select().from(facts).where(eq(facts.id, id)).get();
      return row && !row.validUntil ? [row] : [];
    });
  }

  private withEvidence(
    { owner, ...fact }: Fact,
    consolidateAt?: string,
  ): Memory {
    const linked = consolidateAt
      ? this.consolidatedIds(fact.id).filter((id) => id !== fact.id)
      : [];
    if (!linked.length) {
      const sources = this.sqlite
        .prepare(`
        SELECT source, session, message, time, quote FROM evidence
        WHERE fact = ? ORDER BY time DESC, source, session, message LIMIT 5
      `)
        .all(fact.id) as Evidence[];
      return { ...fact, evidence: sources };
    }
    const sources = this.sqlite
      .prepare(`
      SELECT e.source, e.session, e.message, e.time, e.quote
      FROM json_each(@linked) AS alias JOIN evidence AS e ON e.fact = alias.value
      JOIN facts AS f ON f.id = e.fact
      WHERE e.fact = @id
        OR (e.time <= @at AND f.owner = @owner AND f.scope = @scope AND f.valid_from <= @at
          AND (f.valid_until IS NULL OR f.valid_until > @at))
      GROUP BY e.source, e.session, e.message, e.time, e.quote
      ORDER BY e.time DESC, e.source, e.session, e.message LIMIT 5
    `)
      .all({
        id: fact.id,
        owner,
        scope: fact.scope,
        at: consolidateAt ?? null,
        linked: JSON.stringify([fact.id, ...linked]),
      }) as Evidence[];
    return { ...fact, evidence: sources };
  }

  recall(owner: string, input: Query): Memory[] {
    const request = query.parse(input);
    const { text, project, mode, limit } = request;
    const instant = request.asOf ?? now();
    const terms = searchTerms(text);
    if (!terms.length) return [];
    const params = {
      owner,
      scope: projectScope(project),
      instant,
      mode,
      day: instant.slice(0, 10),
      limit,
    };
    const search = this.sqlite.prepare(`
      SELECT f.id, f.key, f.text FROM facts_fts
      JOIN facts AS f ON f.rowid = facts_fts.rowid
      WHERE facts_fts MATCH @match AND f.owner = @owner AND f.scope IN ('personal', @scope)
        AND f.valid_from <= @instant
        AND (@mode = 'history' OR f.valid_until IS NULL OR f.valid_until > @instant)
        AND (@mode != 'upcoming' OR f.event_date >= @day)
      ORDER BY bm25(facts_fts, 2, 1), f.valid_from DESC, f.id LIMIT @limit
    `);
    const strictRows = search.all({
      ...params,
      match: terms.map((term) => `"${term}"`).join(" AND "),
    }) as { id: string; key: string; text: string }[];
    const seen = new Set(strictRows.map((row) => row.id));
    const ids = strictRows.map((row) => row.id);
    if (ids.length < limit && terms.length >= 2) {
      const anchors = terms.filter((term) => !generic.has(term));
      if (anchors.length >= 1) {
        const minAnchors = Math.min(2, anchors.length);
        const relaxedRows = search.all({
          ...params,
          limit: Math.min(30, limit * 4),
          match: anchors.map((term) => `"${term}"`).join(" OR "),
        }) as { id: string; key: string; text: string }[];
        for (const row of relaxedRows) {
          if (seen.has(row.id)) continue;
          const words = new Set(searchTerms(`${row.key} ${row.text}`));
          const matchedAnchors = anchors.filter((term) =>
            words.has(term),
          ).length;
          if (matchedAnchors < minAnchors) continue;
          seen.add(row.id);
          ids.push(row.id);
          if (ids.length >= limit) break;
        }
      }
    }
    return ids.flatMap((id) => {
      const fact = this.fact(
        owner,
        id,
        project,
        mode === "history" ? undefined : instant,
      );
      return fact ? [fact] : [];
    });
  }

  unembedded(model: string): { id: string; text: string } | undefined {
    return this.sqlite
      .prepare(`
      SELECT f.id, f.text FROM facts AS f
      LEFT JOIN embeddings AS e ON f.id = e.fact AND e.model = ?
      WHERE e.fact IS NULL ORDER BY f.rowid LIMIT 1
    `)
      .get(model) as { id: string; text: string } | undefined;
  }

  indexVector(id: string, model: string, vector: Float32Array) {
    this.sqlite
      .prepare(`
      INSERT INTO embeddings (fact, model, vector)
      SELECT id, @model, @vector FROM facts WHERE id = @id
      ON CONFLICT (fact) DO UPDATE SET model = excluded.model, vector = excluded.vector
    `)
      .run({
        id,
        model,
        vector: Buffer.from(
          vector.buffer,
          vector.byteOffset,
          vector.byteLength,
        ),
      });
  }

  dense(
    owner: string,
    input: Query,
    model: string,
    vector: Float32Array,
  ): Memory[] {
    const request = query.parse(input);
    const instant = request.asOf ?? now();
    const anchors = searchTerms(request.text).filter(
      (word) => !generic.has(word),
    );
    if (!anchors.length) return [];
    const rows = this.sqlite
      .prepare(`
      SELECT f.id, f.text, f.key, e.vector FROM facts AS f JOIN embeddings AS e ON f.id = e.fact
      WHERE e.model = @model AND f.owner = @owner AND f.scope IN ('personal', @scope)
        AND f.valid_from <= @instant
        AND (@mode = 'history' OR f.valid_until IS NULL OR f.valid_until > @instant)
        AND (@mode != 'upcoming' OR f.event_date >= @day)
      ORDER BY f.valid_from DESC LIMIT 10000
    `)
      .all({
        model,
        owner,
        scope: projectScope(request.project),
        instant,
        mode: request.mode,
        day: instant.slice(0, 10),
      }) as { id: string; text: string; key: string; vector: Buffer }[];
    const ranked: { id: string; score: number }[] = [];
    for (const row of rows) {
      if (row.vector.byteLength !== vector.byteLength) continue;
      const words = searchTerms(`${row.key} ${row.text}`);
      if (!anchors.some((word) => words.includes(word))) continue;
      let score = 0;
      for (let i = 0; i < vector.length; i++) {
        score += row.vector.readFloatLE(i * 4) * (vector[i] ?? 0);
      }
      if (score >= 0.75) ranked.push({ id: row.id, score });
    }
    return ranked
      .sort((a, b) => b.score - a.score)
      .slice(0, request.limit)
      .flatMap(({ id }) => {
        const fact = this.fact(
          owner,
          id,
          request.project,
          request.mode === "history" ? undefined : instant,
        );
        return fact ? [fact] : [];
      });
  }

  profile(owner: string): Memory[] {
    return this.db
      .select()
      .from(facts)
      .where(
        and(
          eq(facts.owner, owner),
          eq(facts.scope, "personal"),
          eq(facts.standing, true),
          isNull(facts.validUntil),
        ),
      )
      .orderBy(asc(facts.key))
      .limit(12)
      .all()
      .map((row) => this.withEvidence(row));
  }

  candidates(owner: string, input: Turn): Memory[] {
    const rows = this.sqlite
      .prepare(`
      SELECT * FROM facts
      WHERE owner = @owner AND scope IN ('personal', @scope) AND valid_until IS NULL AND valid_from <= @time
      ORDER BY (SELECT max(time) FROM evidence WHERE fact = facts.id) DESC, id LIMIT 12
    `)
      .all({ owner, scope: projectScope(input.project), time: input.time }) as {
      id: string;
    }[];
    const relevant = this.recall(owner, {
      text: input.text.slice(0, 2000),
      project: input.project,
      asOf: input.time,
    }).filter(({ validUntil }) => validUntil === null);
    const ids = [...new Set([...relevant, ...rows].map(({ id }) => id))].slice(
      0,
      12,
    );
    return ids.flatMap((id) => {
      const fact = this.fact(owner, id, input.project);
      return fact ? [fact] : [];
    });
  }

  complete(
    owner: string,
    claim: Claim,
    input: Turn,
    candidates: Memory[],
    output: unknown,
    clock = Date.now(),
  ) {
    const payload = JSON.stringify(turn.parse(input));
    const { operations } = proposals.parse(output);
    const visible = new Set(candidates.map((candidate) => candidate.id));
    const used = new Set<string>();
    const recordedAt = new Date(clock).toISOString();
    return this.db.transaction(
      (tx) => {
        const live = tx.select().from(jobs).where(eq(jobs.id, claim.id)).get();
        if (
          !live ||
          live.owner !== owner ||
          live.payload !== payload ||
          live.lease !== claim.lease ||
          live.expires === null ||
          live.expires <= clock ||
          live.status !== "running"
        )
          return 0;
        let applied = 0;
        for (const operation of operations) {
          if (
            !input.text.includes(operation.quote) ||
            !eligibleText(operation.quote)
          )
            continue;
          const target =
            "target" in operation && visible.has(operation.target)
              ? tx
                  .select()
                  .from(facts)
                  .where(eq(facts.id, operation.target))
                  .get()
              : undefined;
          if (
            "target" in operation &&
            (!target ||
              target.owner !== owner ||
              target.validUntil !== null ||
              (target.scope !== "personal" &&
                target.scope !== projectScope(input.project)) ||
              input.time <= target.validFrom)
          )
            continue;

          if (target) {
            const last = tx
              .select({ time: evidence.time })
              .from(evidence)
              .where(eq(evidence.fact, target.id))
              .orderBy(desc(evidence.time))
              .limit(1)
              .get();
            if (last && last.time >= input.time) continue;
          }
          const aliases =
            target &&
            (operation.action === "supersede" || operation.action === "end")
              ? this.currentConsolidatedRows(target)
              : [];
          if (
            aliases.some((alias) => {
              if (alias.validFrom >= input.time) return true;
              return Boolean(
                tx
                  .select({ time: evidence.time })
                  .from(evidence)
                  .where(
                    and(
                      eq(evidence.fact, alias.id),
                      sql`${evidence.time} >= ${input.time}`,
                    ),
                  )
                  .get(),
              );
            })
          )
            continue;
          const subject =
            operation.action === "repeat" || operation.action === "end"
              ? target
              : operation;
          if (!subject) continue;
          const scope =
            operation.action === "add" || operation.action === "supersede"
              ? operation.scope === "project" && input.project
                ? projectScope(input.project)
                : operation.scope
              : target?.scope;
          if (
            !scope ||
            scope === "project" ||
            (target && (scope !== target.scope || subject.key !== target.key))
          )
            continue;
          const key = digest("topic", owner, scope, subject.key);
          if (
            used.has(key) ||
            tx.select().from(suppressions).where(eq(suppressions.id, key)).get()
          )
            continue;
          let factId = target?.id;

          if (operation.action === "add" || operation.action === "supersede") {
            if (
              !eligibleText(operation.text) ||
              (operation.eventDate && operation.category !== "event")
            )
              continue;
            if (
              scope === "personal" &&
              (operation.category === "project" ||
                operation.category === "decision")
            )
              continue;
            if (
              operation.category === "preference" &&
              (oneOff.test(input.text) ||
                (operation.standing &&
                  !explicitPreference.test(operation.quote)))
            )
              continue;
            const statedDay = operation.quote.match(/\b\d{4}-\d{2}-\d{2}\b/gu);
            if (
              statedDay?.length === 1 &&
              operation.eventDate &&
              statedDay[0] !== operation.eventDate
            )
              continue;
            if (
              operation.action === "add" &&
              tx
                .select()
                .from(facts)
                .where(
                  and(
                    eq(facts.owner, owner),
                    eq(facts.scope, scope),
                    eq(facts.key, operation.key),
                  ),
                )
                .get()
            )
              continue;
            if (
              target &&
              (target.category !== operation.category ||
                (target.text === operation.text &&
                  target.eventDate === (operation.eventDate ?? null)))
            )
              continue;
            factId = randomUUID();
            tx.insert(facts)
              .values({
                id: factId,
                owner,
                scope,
                key: operation.key,
                category: operation.category,
                text: operation.text,
                eventDate: operation.eventDate ?? null,
                standing:
                  scope === "personal" &&
                  Boolean(operation.standing) &&
                  operation.category === "preference",
                validFrom: input.time,
                recordedAt,
                supersedes: target?.id ?? null,
              })
              .run();
          }
          if (!factId) continue;
          if (
            target &&
            (operation.action === "supersede" || operation.action === "end")
          ) {
            for (const row of [target, ...aliases]) {
              tx.update(facts)
                .set({ validUntil: input.time })
                .where(eq(facts.id, row.id))
                .run();
            }
          }
          tx.insert(evidence)
            .values({
              fact: factId,
              source: input.source,
              session: input.session,
              message: input.message,
              time: input.time,
              quote: operation.quote,
            })
            .onConflictDoNothing()
            .run();
          used.add(key);
          applied++;
        }
        tx.update(jobs)
          .set({
            status: "done",
            lease: null,
            expires: null,
            payload: null,
            error: null,
          })
          .where(eq(jobs.id, claim.id))
          .run();
        return applied;
      },
      { behavior: "immediate" },
    );
  }

  forget(owner: string, id: string, project?: string) {
    return this.db.transaction(
      (tx) => {
        const root = this.fact(owner, id, project);
        if (!root) return false;
        const rows = new Map(
          this.history(owner, id, project).map((row) => [row.id, row]),
        );
        // Follow confirmed exact links from any version, including ended aliases.
        for (const row of rows.values()) {
          for (const linked of this.consolidatedIds(row.id)) {
            if (rows.has(linked)) continue;
            for (const version of this.history(owner, linked, project))
              rows.set(version.id, version);
          }
        }
        const blocked = new Set<string>();
        for (const row of rows.values()) {
          blocked.add(digest("topic", owner, row.scope, row.key));
          // Read all evidence here; presentation limits must not limit deletion.
          for (const source of tx
            .select()
            .from(evidence)
            .where(eq(evidence.fact, row.id))
            .all()) {
            blocked.add(
              digest(
                "turn",
                owner,
                source.source,
                source.session,
                source.message,
              ),
            );
          }
        }
        for (const key of blocked) {
          tx.insert(suppressions)
            .values({ id: key })
            .onConflictDoNothing()
            .run();
          tx.delete(jobs).where(eq(jobs.id, key)).run();
        }
        for (const id of rows.keys())
          tx.delete(facts).where(eq(facts.id, id)).run();
        return true;
      },
      { behavior: "immediate" },
    );
  }

  correct(
    owner: string,
    input: { id: string; project?: string; text: string; eventDate?: string },
  ) {
    if (!eligibleText(input.text)) return { error: "invalid-text" } as const;
    return this.db.transaction(
      (tx) => {
        const root = this.fact(owner, input.id, input.project);
        if (!root || root.validUntil) return { error: "stale-fact" } as const;
        if (input.eventDate && root.category !== "event")
          return { error: "invalid-event-date" } as const;
        const when = now();
        if (when <= root.validFrom) return { error: "stale-fact" } as const;
        const eventDate = input.eventDate ?? root.eventDate;
        if (input.text === root.text && eventDate === root.eventDate)
          return { fact: root };
        const id = randomUUID();
        for (const row of [root, ...this.currentConsolidatedRows(root)]) {
          tx.update(facts)
            .set({ validUntil: when })
            .where(eq(facts.id, row.id))
            .run();
        }
        const { evidence: _sources, ...version } = root;
        tx.insert(facts)
          .values({
            ...version,
            id,
            owner,
            text: input.text,
            eventDate,
            validFrom: when,
            recordedAt: when,
            supersedes: root.id,
          })
          .run();
        tx.insert(evidence)
          .values({
            fact: id,
            source: "manual",
            session: "memory-ui",
            message: randomUUID(),
            time: when,
            quote: input.text,
          })
          .run();
        return { fact: this.fact(owner, id, input.project) };
      },
      { behavior: "immediate" },
    );
  }

  optedOut(owner: string, source: string, session: string) {
    return Boolean(
      this.db
        .select()
        .from(suppressions)
        .where(eq(suppressions.id, digest("session", owner, source, session)))
        .get(),
    );
  }

  optOut(owner: string, source: string, session: string) {
    const id = digest("session", owner, source, session);
    this.db.transaction(
      (tx) => {
        tx.insert(suppressions).values({ id }).onConflictDoNothing().run();
        tx.delete(jobs).where(eq(jobs.session, id)).run();
      },
      { behavior: "immediate" },
    );
  }

  purgeSession(owner: string, source: string, session: string) {
    this.db.transaction(
      (tx) => {
        this.optOut(owner, source, session);
        this.sqlite
          .prepare(`
        DELETE FROM evidence
        WHERE source = @source AND session = @session AND fact IN (SELECT id FROM facts WHERE owner = @owner)
      `)
          .run({ owner, source, session });
        this.sqlite
          .prepare(`
        DELETE FROM facts
        WHERE owner = ? AND NOT EXISTS (SELECT 1 FROM evidence WHERE fact = facts.id)
      `)
          .run(owner);
        tx.update(facts)
          .set({ supersedes: null })
          .where(
            and(
              eq(facts.owner, owner),
              sql`${facts.supersedes} NOT IN (SELECT id FROM facts)`,
            ),
          )
          .run();
      },
      { behavior: "immediate" },
    );
  }

  status(owner: string) {
    return this.sqlite
      .prepare(`
      SELECT kind, status, error, count(*) AS count FROM jobs WHERE owner = ? GROUP BY kind, status, error
    `)
      .all(owner) as {
      kind: string;
      status: string;
      error: string | null;
      count: number;
    }[];
  }

  enqueueDream(owner: string, day = now().slice(0, 10), retry = false) {
    const id = digest("dream", owner, day);
    const saved = this.db
      .insert(jobs)
      .values({
        id,
        owner,
        session: "",
        kind: "dream",
        payload: "{}",
        status: "pending",
        attempts: 0,
        available: Date.now(),
      })
      .onConflictDoNothing()
      .run();
    if (saved.changes || !retry) return Boolean(saved.changes);
    return Boolean(
      this.db
        .update(jobs)
        .set({
          status: "pending",
          attempts: 0,
          available: Date.now(),
          error: null,
        })
        .where(and(eq(jobs.id, id), eq(jobs.status, "failed")))
        .run().changes,
    );
  }

  hasDreamFacts(owner: string) {
    return Boolean(
      this.sqlite
        .prepare(`
      SELECT 1 FROM facts WHERE owner = ? AND valid_until IS NULL LIMIT 1 OFFSET 1
    `)
        .get(owner),
    );
  }

  dreamCandidates(owner: string): DreamWindow {
    const cursor =
      this.db
        .select()
        .from(dreamProgress)
        .where(eq(dreamProgress.owner, owner))
        .get()?.cursor ?? 0;
    const scan = this.sqlite.prepare(`
      SELECT rowid, id FROM facts
      WHERE owner = ? AND rowid > ? AND valid_until IS NULL
      ORDER BY rowid LIMIT 17
    `);
    let rows = scan.all(owner, cursor) as { rowid: number; id: string }[];
    if (!rows.length && cursor) rows = scan.all(owner, 0) as typeof rows;
    const ids = rows.slice(0, 16);
    const anchors = ids.flatMap(({ id }) => {
      const row = this.db.select().from(facts).where(eq(facts.id, id)).get();
      return row ? [row] : [];
    });
    const candidates = new Map(anchors.map((fact) => [fact.id, fact]));
    const neighbors = this.sqlite.prepare(`
      SELECT f.id FROM facts_fts JOIN facts f ON f.rowid = facts_fts.rowid
      WHERE facts_fts MATCH @match AND f.owner = @owner AND f.scope = @scope
        AND f.category = @category AND f.valid_until IS NULL AND f.id != @id
      ORDER BY (f.text = @text) DESC, bm25(facts_fts, 2, 1), f.id LIMIT 2
    `);
    for (const anchor of anchors) {
      const terms = searchTerms(`${anchor.key} ${anchor.text}`).filter(
        (term) => !generic.has(term) && !/^\d+$/u.test(term),
      );
      if (!terms.length) continue;
      const matches = neighbors.all({
        match: terms.map((word) => `"${word}"`).join(" OR "),
        owner,
        scope: anchor.scope,
        category: anchor.category,
        id: anchor.id,
        text: anchor.text,
      }) as { id: string }[];
      for (const { id } of matches) {
        if (candidates.has(id)) continue;
        const row = this.db.select().from(facts).where(eq(facts.id, id)).get();
        if (row) candidates.set(id, row);
      }
    }
    return {
      anchors,
      candidates: [...candidates.values()],
      nextCursor: rows.length > ids.length ? (ids.at(-1)?.rowid ?? 0) : 0,
    };
  }

  finishDream(
    claim: Claim,
    window: DreamWindow,
    proposals: DreamPair[],
    clock = Date.now(),
  ) {
    return this.db.transaction(
      (tx) => {
        const job = tx.select().from(jobs).where(eq(jobs.id, claim.id)).get();
        if (
          job?.kind !== "dream" ||
          job.lease !== claim.lease ||
          job.expires === null ||
          job.expires <= clock
        )
          return;
        const snapshot = new Set(window.candidates.map((fact) => fact.id));
        const anchors = new Set(window.anchors.map((fact) => fact.id));
        const operations: DreamPair[] = [...proposals];
        for (const a of window.anchors) {
          for (const b of window.candidates) {
            if (a.id !== b.id && exactDuplicate(a, b))
              operations.push({ first: a.id, second: b.id, kind: "duplicate" });
          }
        }
        for (const operation of operations) {
          const [first, second] = [
            operation.first,
            operation.second,
          ].sort() as [string, string];
          if (
            first === second ||
            !snapshot.has(first) ||
            !snapshot.has(second) ||
            (!anchors.has(first) && !anchors.has(second))
          )
            continue;
          const a = tx.select().from(facts).where(eq(facts.id, first)).get();
          const b = tx.select().from(facts).where(eq(facts.id, second)).get();
          if (
            !a ||
            !b ||
            a.owner !== job.owner ||
            b.owner !== job.owner ||
            a.scope !== b.scope ||
            a.category !== b.category ||
            a.validUntil ||
            b.validUntil
          )
            continue;
          const exact = exactDuplicate(a, b);
          if (exact && operation.kind === "contradiction") continue;
          tx.insert(reviews)
            .values({
              id: randomUUID(),
              first,
              second,
              kind: exact ? "consolidated" : operation.kind,
              recordedAt: new Date(clock).toISOString(),
            })
            .onConflictDoNothing()
            .run();
        }
        tx.insert(dreamProgress)
          .values({ owner: job.owner, cursor: window.nextCursor })
          .onConflictDoUpdate({
            target: dreamProgress.owner,
            set: { cursor: window.nextCursor },
          })
          .run();
        tx.update(jobs)
          .set({
            status: "done",
            lease: null,
            expires: null,
            payload: null,
            error: null,
          })
          .where(eq(jobs.id, claim.id))
          .run();
      },
      { behavior: "immediate" },
    );
  }

  dreamReviews(owner: string, project?: string) {
    return this.sqlite
      .prepare(`
      SELECT r.id, r.first, r.second, r.kind, r.recorded_at AS recordedAt
      FROM dream_reviews AS r
      JOIN facts AS a ON a.id = r.first JOIN facts AS b ON b.id = r.second
      WHERE a.owner = @owner AND b.owner = @owner AND a.scope = b.scope AND a.scope IN ('personal', @scope)
        AND a.valid_until IS NULL AND b.valid_until IS NULL
      ORDER BY r.recorded_at DESC LIMIT 30
    `)
      .all({ owner, scope: projectScope(project) });
  }

  brief(
    owner: string,
    input: BriefQuery = {},
    clock = Date.now(),
  ): BriefEntry[] {
    const request = briefQuery.parse(input);
    const cutoff = new Date(clock - request.hours * 3_600_000).toISOString();
    const rows = this.sqlite
      .prepare(`
      SELECT e.session, e.source, f.scope, e.time, f.text
      FROM evidence AS e
      JOIN facts AS f ON f.id = e.fact
      WHERE f.owner = @owner
        AND f.valid_until IS NULL
        AND f.scope IN ('personal', @scope)
        AND e.time >= @cutoff
        AND e.source != 'manual'
        AND (@excludeSession IS NULL OR e.session != @excludeSession)
      ORDER BY e.time DESC, f.recorded_at DESC, f.id
      LIMIT 100
    `)
      .all({
        owner,
        scope: projectScope(request.project),
        cutoff,
        excludeSession: request.excludeSession ?? null,
      }) as {
      session: string;
      source: string;
      scope: string;
      time: string;
      text: string;
    }[];
    const seen = new Set<string>();
    const entries: BriefEntry[] = [];
    for (const row of rows) {
      if (this.optedOut(owner, row.source, row.session)) continue;
      const key = `${row.source}\0${row.session}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        session: row.session,
        source: row.source,
        scope: row.scope,
        time: row.time,
        summary: row.text.replace(/\s+/gu, " ").trim().slice(0, 160),
      });
      if (entries.length >= request.limit) break;
    }
    return entries;
  }

  snapshot(owner: string): Omit<Fact, "owner">[] {
    return this.db
      .select()
      .from(facts)
      .where(eq(facts.owner, owner))
      .orderBy(
        asc(facts.scope),
        desc(facts.standing),
        asc(facts.category),
        desc(facts.validFrom),
        asc(facts.id),
      )
      .all()
      .map(({ owner: _owner, ...fact }) => fact);
  }
}
