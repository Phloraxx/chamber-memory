import {
  blob,
  index,
  integer,
  sqliteTable,
  text,
  unique,
} from "drizzle-orm/sqlite-core";

export const facts = sqliteTable(
  "facts",
  {
    id: text().primaryKey(),
    owner: text().notNull(),
    scope: text().notNull(),
    key: text().notNull(),
    category: text().notNull(),
    text: text().notNull(),
    eventDate: text("event_date"),
    standing: integer({ mode: "boolean" }).notNull(),
    validFrom: text("valid_from").notNull(),
    validUntil: text("valid_until"),
    recordedAt: text("recorded_at").notNull(),
    supersedes: text(),
  },
  (row) => [
    index("facts_scope_key").on(row.owner, row.scope, row.key, row.validUntil),
  ],
);

export const evidence = sqliteTable(
  "evidence",
  {
    fact: text()
      .notNull()
      .references(() => facts.id, { onDelete: "cascade" }),
    source: text().notNull(),
    session: text().notNull(),
    message: text().notNull(),
    time: text().notNull(),
    quote: text().notNull(),
  },
  (row) => [
    unique().on(row.fact, row.source, row.session, row.message, row.quote),
  ],
);

export const jobs = sqliteTable(
  "jobs",
  {
    id: text().primaryKey(),
    owner: text().notNull(),
    kind: text().notNull(),
    session: text().notNull(),
    payload: text(),
    status: text().notNull(),
    attempts: integer().notNull(),
    available: integer().notNull(),
    lease: text(),
    expires: integer(),
    error: text(),
  },
  (row) => [
    index("jobs_ready").on(row.status, row.available),
    index("jobs_session").on(row.session, row.status),
  ],
);

export const suppressions = sqliteTable("suppressions", {
  id: text().primaryKey(),
});

export const embeddings = sqliteTable("embeddings", {
  fact: text()
    .primaryKey()
    .references(() => facts.id, { onDelete: "cascade" }),
  model: text().notNull(),
  vector: blob({ mode: "buffer" }).notNull(),
});

export const reviews = sqliteTable(
  "dream_reviews",
  {
    id: text().primaryKey(),
    first: text()
      .notNull()
      .references(() => facts.id, { onDelete: "cascade" }),
    second: text()
      .notNull()
      .references(() => facts.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    recordedAt: text("recorded_at").notNull(),
  },
  (row) => [
    unique().on(row.first, row.second, row.kind),
    index("dream_reviews_second").on(row.second),
  ],
);

export const dreamProgress = sqliteTable("dream_progress", {
  owner: text().primaryKey(),
  cursor: integer().notNull(),
});

export const archiveCandidates = sqliteTable(
  "archive_candidates",
  {
    id: text().primaryKey(),
    owner: text().notNull(),
    scope: text().notNull(),
    archive: text().notNull(),
    originalId: text("original_id").notNull(),
    version: text().notNull(),
    category: text().notNull(),
    text: text().notNull(),
    sourceTime: text("source_time").notNull(),
    validFrom: text("valid_from"),
    validUntil: text("valid_until"),
  },
  (row) => [
    index("archive_candidates_owner_scope").on(
      row.owner,
      row.scope,
      row.sourceTime,
    ),
  ],
);

export const modelUsage = sqliteTable(
  "model_usage",
  {
    id: text().primaryKey(),
    owner: text().notNull(),
    day: text().notNull(),
    kind: text().notNull(),
    calls: integer().notNull(),
  },
  (row) => [index("model_usage_owner_day").on(row.owner, row.day)],
);
