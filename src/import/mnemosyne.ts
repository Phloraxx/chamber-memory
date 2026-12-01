import { z } from "zod";
import { ImportError } from "./schema.js";

export type LegacyClass =
  | "derived"
  | "evidence"
  | "operational"
  | "unclassified";
export type LegacyDisposition =
  | "candidate-only"
  | "evidence-only"
  | "ignored"
  | "unclassified";
export type Promotion = "forbidden" | "none";

const derived = new Set([
  "canonical_facts",
  "facts",
  "consolidated_facts",
  "memoria_facts",
  "memoria_timelines",
  "memoria_instructions",
  "memoria_preferences",
  "memoria_kg",
  "memoria_persona",
  "gists",
  "annotations",
  "triples",
  "conflicts",
  "conflict_probe_pending",
  "consolidation_log",
]);

const evidence = new Set([
  "working_memory",
  "episodic_memory",
  "memories",
  "scratchpad",
  "media_moments",
  "media_assets",
]);

const operational = new Set([
  "memory_events",
  "memory_audit_events",
  "memory_validations",
  "memory_embeddings",
  "graph_edges",
]);

const shadow = /^(?:sqlite_|fts_|vec_)/;
const columnUnion = z.union([
  z.string().min(1).max(100),
  z.looseObject({ name: z.string().min(1).max(100) }),
]);

export const mnemosyneCatalog = z.union([
  z.looseObject({
    tables: z
      .array(
        z.looseObject({
          name: z.string().min(1).max(100),
          columns: z.array(columnUnion).max(300).optional(),
          rows: z.number().int().min(0).optional(),
        }),
      )
      .max(300),
  }),
  z
    .array(
      z.looseObject({
        name: z.string().min(1).max(100),
        columns: z.array(columnUnion).max(300).optional(),
        rows: z.number().int().min(0).optional(),
      }),
    )
    .max(300),
]);

export type MnemosyneTable = {
  name: string;
  columns: number;
  rows?: number;
  classification: LegacyClass;
  disposition: LegacyDisposition;
  promotion: Promotion;
  importable: false;
  autoEnqueue: false;
};

export type MnemosyneInventory = {
  source: "mnemosyne";
  tables: MnemosyneTable[];
  counts: Record<LegacyClass, number>;
};

function classify(name: string): LegacyClass {
  if (derived.has(name)) return "derived";
  if (evidence.has(name)) return "evidence";
  if (operational.has(name) || shadow.test(name)) return "operational";
  return "unclassified";
}

function disposition(kind: LegacyClass): LegacyDisposition {
  if (kind === "derived") return "candidate-only";
  if (kind === "evidence") return "evidence-only";
  if (kind === "operational") return "ignored";
  return "unclassified";
}

/**
 * Classifies a Mnemosyne schema/count inventory. Accepts metadata only; the
 * importer never opens a Mnemosyne database and never reads row content.
 */
export function classifyMnemosyneCatalog(input: unknown): MnemosyneInventory {
  const parsed = mnemosyneCatalog.safeParse(input);
  if (!parsed.success)
    throw new ImportError(
      "invalid-inventory",
      "Expected a metadata-only Mnemosyne table inventory",
    );
  const raw = Array.isArray(parsed.data) ? parsed.data : parsed.data.tables;
  const counts: Record<LegacyClass, number> = {
    derived: 0,
    evidence: 0,
    operational: 0,
    unclassified: 0,
  };
  const tables = raw.map((table) => {
    const kind = classify(table.name);
    counts[kind]++;
    return {
      name: table.name,
      columns: table.columns?.length ?? 0,
      ...(table.rows === undefined ? {} : { rows: table.rows }),
      classification: kind,
      disposition: disposition(kind),
      promotion:
        kind === "operational" ? ("none" as const) : ("forbidden" as const),
      importable: false as const,
      autoEnqueue: false as const,
    };
  });
  return { source: "mnemosyne", tables, counts };
}

const contentFields = [
  "content",
  "text",
  "value",
  "body",
  "object",
  "summary_preview",
  "context_snippet",
  "instruction",
  "preference",
  "description",
  "quote",
] as const;

const candidateMetadata = z.strictObject({
  source: z.literal("mnemosyne").optional(),
  table: z.string().min(1).max(100),
  sourceId: z.string().min(1).max(200),
  kind: z.string().min(1).max(100).optional(),
  scope: z.string().min(1).max(200).optional(),
  trustTier: z.string().min(1).max(50).optional(),
  timestamp: z.string().min(1).max(64).optional(),
  validFrom: z.string().min(1).max(64).optional(),
  validUntil: z.string().min(1).max(64).optional(),
  sourceMemoryId: z.string().min(1).max(200).optional(),
});

export type LegacyCandidate = z.infer<typeof candidateMetadata> & {
  source: "mnemosyne";
  classification: LegacyClass;
  disposition: "candidate-only" | "ignored";
  promotion: "forbidden";
  reason:
    | "legacy-derived-not-user-assertion"
    | "legacy-record-not-user-turn"
    | "not-importable";
};

function candidateReason(kind: LegacyClass): LegacyCandidate["reason"] {
  if (kind === "derived") return "legacy-derived-not-user-assertion";
  if (kind === "evidence") return "legacy-record-not-user-turn";
  return "not-importable";
}

/**
 * Builds an auditable candidates list from metadata-only records. Any row
 * content is refused outright: legacy derived facts must never become user
 * assertions, so there is deliberately no Turn conversion here.
 */
export function buildLegacyCandidates(
  records: readonly unknown[],
): LegacyCandidate[] {
  return records.map((record) => {
    if (record && typeof record === "object") {
      const leaked = contentFields.find((field) =>
        Object.hasOwn(record, field),
      );
      if (leaked) {
        throw new ImportError(
          "candidate-content-refused",
          `Candidate metadata must not include row content field "${leaked}"`,
        );
      }
    }
    const parsed = candidateMetadata.safeParse(record);
    if (!parsed.success)
      throw new ImportError(
        "invalid-inventory",
        "Candidate metadata is malformed",
      );
    const kind = classify(parsed.data.table);
    return {
      ...parsed.data,
      source: "mnemosyne",
      classification: kind,
      disposition: kind === "operational" ? "ignored" : "candidate-only",
      promotion: "forbidden",
      reason: candidateReason(kind),
    };
  });
}
