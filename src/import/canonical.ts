import { createHash } from "node:crypto";
import { z } from "zod";
import { loopbackUrl, memoryClient } from "../core/client.js";
import {
  archiveCandidate,
  archiveTextMax,
  eligibleText,
  id,
} from "../core/contracts.js";
import type { Sender } from "./opencode.js";
import { ImportError } from "./schema.js";

export const canonicalLimits = {
  maxRecords: 5_000,
  maxCandidatesDefault: 500,
  maxCandidatesHard: 5_000,
  maxCharsHard: 2_000_000,
  maxText: archiveTextMax,
  maxLedgerEntries: 2_000,
} as const;
export const candidateLimits = canonicalLimits;

/** Rollback canonical-facts.json: top-level array of these objects. */
export const canonicalFactRecord = z.looseObject({
  body: z.string().min(1).max(100_000),
  category: z.string().min(1).max(200),
  confidence: z.number(),
  created_at: z.string(),
  id: z.union([z.number(), z.string().min(1).max(200)]),
  name: z.string().max(200),
  owner_id: z.string().min(1).max(200),
  source: z.string(),
  valid_from: z.string(),
  valid_until: z.string().nullable(),
  version: z.union([z.number(), z.string().min(1).max(200)]),
  writer_home: z.string(),
  writer_id: z.string(),
});
export type CanonicalFact = z.infer<typeof canonicalFactRecord>;

export const canonicalFactsFile = z
  .array(canonicalFactRecord)
  .max(canonicalLimits.maxRecords);

export const ownerScope = z.strictObject({
  scope: z.enum(["personal", "project"]),
  project: id.optional(),
});
export type OwnerScope = z.infer<typeof ownerScope>;
export type OwnerScopes = Record<string, OwnerScope>;

const ownerScopesSchema = z.record(z.string().min(1).max(200), ownerScope);
const reservedProjects = new Set(["personal", "skip", "global"]);

/** Validates the explicit owner -> scope map. No defaults, no guessing. */
export function parseOwnerScopes(input: unknown): OwnerScopes {
  const parsed = ownerScopesSchema.safeParse(input);
  if (!parsed.success) {
    throw new ImportError(
      "invalid-owner-map",
      "Owner map must map each owner_id to { scope, project? }",
    );
  }
  for (const [owner, value] of Object.entries(parsed.data)) {
    if (value.scope === "personal" && value.project !== undefined) {
      throw new ImportError(
        "invalid-owner-map",
        `Owner ${owner} maps personal scope to a project`,
      );
    }
    if (
      value.scope === "project" &&
      (!value.project ||
        reservedProjects.has(value.project) ||
        !id.safeParse(value.project).success)
    ) {
      throw new ImportError(
        "invalid-owner-map",
        `Owner ${owner} needs a valid project id`,
      );
    }
  }
  return parsed.data;
}

export const candidateRequest = archiveCandidate.safeExtend({
  archive: z.literal("mnemosyne"),
});
export type CandidateRequest = z.infer<typeof candidateRequest>;

export const candidateSkipReasons = [
  "unmapped-owner",
  "shared-owner-unknown",
  "shared-owner-rejected",
  "owner-scope-invalid",
  "invalid-record",
  "empty-text",
  "too-long",
  "ineligible-text",
  "invalid-time",
  "invalid-validity",
  "duplicate",
  "cap-reached",
  "ledger-overflow",
] as const;
export type CandidateSkipReason = (typeof candidateSkipReasons)[number];

export type CandidateLedgerEntry = {
  ordinal: number;
  source: "mnemosyne";
  originalId?: string;
  version?: string;
  owner?: string;
  reason: CandidateSkipReason;
  detail?: string;
};

export type CanonicalVerification = {
  count: number;
  fields: Record<string, Record<string, number>>;
  dateFormats: Record<
    "created_at" | "valid_from" | "valid_until",
    Record<string, number>
  >;
  owners: number;
  categories: number;
  duplicateIdVersions: number;
};

export type PlannedCandidate = {
  ordinal: number;
  owner: string;
  originalId: string;
  version: string;
  scope: "personal" | "project";
  project?: string;
  category: string;
  sourceTime: string;
  validFrom?: string;
  validUntil?: string;
  chars: number;
  hash: string;
  request: CandidateRequest;
};

export type CandidatePlan = {
  verification: CanonicalVerification;
  candidates: PlannedCandidate[];
  ledger: CandidateLedgerEntry[];
  counts: {
    records: number;
    eligible: number;
    skipped: number;
    owners: number;
    categories: number;
  };
};

export type CandidatePlanOptions = {
  ownerScopes: unknown;
  maxCandidates?: number;
  now?: number;
};

export type CandidateCaps = { maxCandidates: number; maxChars: number };
export type CandidateSubmitResult = {
  sent: number;
  accepted: number;
  deduplicated: number;
  failed: number;
  stopped?: "failure";
  entries: Array<{
    ordinal: number;
    originalId: string;
    version: string;
    disposition: "accepted" | "deduplicated" | "failed";
  }>;
};

export type CandidateSubmitOptions = {
  endpoint: string | URL;
  token: string;
  approval: boolean;
  caps: CandidateCaps;
  stopOnError?: boolean;
};

export const candidateCapsSchema = z.strictObject({
  maxCandidates: z.number().int().min(1).max(canonicalLimits.maxCandidatesHard),
  maxChars: z.number().int().min(1).max(canonicalLimits.maxCharsHard),
});

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const naive = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/;
const isoLocal = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?$/;
const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function typeOf(value: unknown) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function dateFormat(value: unknown) {
  if (value === null) return "null";
  if (typeof value !== "string") return "nonstring";
  if (dateOnly.test(value)) return "date-only";
  if (!naive.test(value)) return zoned.test(value) ? "datetime-zoned" : "other";
  return /Z$|[+-]\d{2}:?\d{2}$/i.test(value)
    ? "datetime-zoned"
    : "datetime-naive";
}

export function parseCanonicalFacts(input: unknown): CanonicalFact[] {
  const parsed = canonicalFactsFile.safeParse(input);
  if (!parsed.success) {
    throw new ImportError(
      "invalid-canonical-facts",
      "Expected a bounded array of canonical-fact objects",
    );
  }
  return parsed.data;
}

/**
 * Type/format inventory only: counts, field value types and timestamp format
 * classes. No field values are returned.
 */
export function verifyCanonicalFacts(
  records: readonly CanonicalFact[],
): CanonicalVerification {
  const keys = Object.keys(
    canonicalFactRecord.shape,
  ) as (keyof CanonicalFact)[];
  const fields: Record<string, Record<string, number>> = {};
  for (const key of keys) {
    const counts: Record<string, number> = {};
    for (const record of records)
      counts[typeOf(record[key])] = (counts[typeOf(record[key])] ?? 0) + 1;
    fields[key] = counts;
  }
  const dateFormats = {
    created_at: {} as Record<string, number>,
    valid_from: {} as Record<string, number>,
    valid_until: {} as Record<string, number>,
  };
  for (const key of ["created_at", "valid_from", "valid_until"] as const) {
    for (const record of records) {
      const format = dateFormat(record[key]);
      dateFormats[key][format] = (dateFormats[key][format] ?? 0) + 1;
    }
  }
  const seen = new Set<string>();
  let duplicateIdVersions = 0;
  for (const record of records) {
    const key = `${String(record.id)}\u0000${String(record.version)}`;
    if (seen.has(key)) duplicateIdVersions++;
    seen.add(key);
  }
  return {
    count: records.length,
    fields,
    dateFormats,
    owners: new Set(records.map((record) => record.owner_id)).size,
    categories: new Set(records.map((record) => record.category)).size,
    duplicateIdVersions,
  };
}

/** Naive timestamps are SQLite UTC (`YYYY-MM-DD HH:MM:SS`) and get a Z. */
function canonicalInstant(
  value: string | null,
  edge: "instant" | "start" | "end",
  max: number,
): string | undefined {
  if (value === null) return;
  const trimmed = value.trim();
  if (!trimmed) return;
  if (dateOnly.test(trimmed)) {
    if (edge === "instant") return;
    const suffix = edge === "start" ? "T00:00:00.000Z" : "T23:59:59.999Z";
    const parsed = Date.parse(`${trimmed}${suffix}`);
    return Number.isFinite(parsed) && parsed <= max
      ? new Date(parsed).toISOString()
      : undefined;
  }
  const normalized = trimmed.replace(" ", "T");
  const withZone = zoned.test(normalized) ? normalized : `${normalized}Z`;
  if (
    !naive.test(trimmed) &&
    !isoLocal.test(normalized) &&
    !zoned.test(normalized)
  )
    return;
  const parsed = Date.parse(withZone);
  if (!Number.isFinite(parsed) || parsed < Date.UTC(1970, 0, 1) || parsed > max)
    return;
  return new Date(parsed).toISOString();
}

function isShared(owner: string) {
  return owner === "shared" || /(?:^|[-_.])shared(?:$|[-_.])/i.test(owner);
}

function limit(value: number | undefined, fallback: number, hard: number) {
  if (value === undefined || !Number.isInteger(value) || value < 1)
    return fallback;
  return Math.min(value, hard);
}

/**
 * Normalizes canonical facts into unverified candidate requests. Owner and
 * scope come only from the explicit map; shared owners must be project-scoped.
 * Sensitive/instruction-like text is rejected, never partially redacted.
 */
export function planCandidateImport(
  records: readonly CanonicalFact[],
  options: CandidatePlanOptions,
): CandidatePlan {
  const ownerScopes = parseOwnerScopes(options.ownerScopes);
  const maxCandidates = limit(
    options.maxCandidates,
    canonicalLimits.maxCandidatesDefault,
    canonicalLimits.maxCandidatesHard,
  );
  const now = options.now ?? Date.now();
  const verification = verifyCanonicalFacts(records);
  const ledger: CandidateLedgerEntry[] = [];
  const candidates: PlannedCandidate[] = [];
  const seen = new Set<string>();

  records.forEach((record, ordinal) => {
    const owner = record.owner_id;
    const originalId = String(record.id);
    const version = String(record.version);
    const mapped = Object.hasOwn(ownerScopes, owner)
      ? ownerScopes[owner]
      : undefined;
    if (!mapped) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: isShared(owner) ? "shared-owner-unknown" : "unmapped-owner",
      });
      return;
    }
    if (isShared(owner) && mapped.scope === "personal") {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "shared-owner-rejected",
      });
      return;
    }
    if (mapped.scope === "project" && !mapped.project) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "owner-scope-invalid",
      });
      return;
    }

    const key = `${originalId}\u0000${version}`;
    if (seen.has(key)) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "duplicate",
      });
      return;
    }
    seen.add(key);

    const text = record.body.trim();
    if (!text) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "empty-text",
      });
      return;
    }
    if (text.length > canonicalLimits.maxText) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "too-long",
      });
      return;
    }
    if (!eligibleText(text)) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "ineligible-text",
      });
      return;
    }

    const category = record.category.trim();
    if (!category || category.length > 100) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "invalid-record",
      });
      return;
    }
    const sourceTime = canonicalInstant(
      record.created_at,
      "instant",
      now + 86_400_000,
    );
    if (!sourceTime) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "invalid-time",
      });
      return;
    }
    const validFrom = canonicalInstant(
      record.valid_from,
      "start",
      Date.UTC(2100, 0, 1),
    );
    const validUntil = canonicalInstant(
      record.valid_until,
      "end",
      Date.UTC(2100, 0, 1),
    );
    if (!validFrom || (record.valid_until !== null && !validUntil)) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "invalid-validity",
      });
      return;
    }
    if (validUntil && Date.parse(validUntil) < Date.parse(validFrom)) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "invalid-validity",
      });
      return;
    }

    const request = candidateRequest.safeParse({
      archive: "mnemosyne",
      originalId,
      version,
      scope: mapped.scope,
      ...(mapped.scope === "project" ? { project: mapped.project } : {}),
      category,
      text,
      sourceTime,
      validFrom,
      ...(validUntil ? { validUntil } : {}),
    });
    if (!request.success) {
      ledger.push({
        ordinal,
        source: "mnemosyne",
        owner,
        originalId,
        version,
        reason: "invalid-record",
      });
      return;
    }

    candidates.push({
      ordinal,
      owner,
      originalId,
      version,
      scope: mapped.scope,
      ...(mapped.scope === "project" ? { project: mapped.project } : {}),
      category,
      sourceTime,
      validFrom,
      ...(validUntil ? { validUntil } : {}),
      chars: text.length,
      hash: hash(text),
      request: request.data,
    });
  });

  const planned = candidates.slice(0, maxCandidates);
  for (const over of candidates.slice(maxCandidates)) {
    ledger.push({
      ordinal: over.ordinal,
      source: "mnemosyne",
      owner: over.owner,
      originalId: over.originalId,
      version: over.version,
      reason: "cap-reached",
    });
  }

  let trimmed = ledger;
  if (ledger.length > canonicalLimits.maxLedgerEntries) {
    trimmed = ledger.slice(0, canonicalLimits.maxLedgerEntries);
    trimmed.push({
      ordinal: records.length,
      source: "mnemosyne",
      reason: "ledger-overflow",
      detail: `${ledger.length - canonicalLimits.maxLedgerEntries} entries omitted`,
    });
  }

  return {
    verification,
    candidates: planned,
    ledger: trimmed,
    counts: {
      records: records.length,
      eligible: candidates.length,
      skipped: trimmed.length,
      owners: verification.owners,
      categories: verification.categories,
    },
  };
}

/**
 * Submits unverified candidates to POST /v1/import/candidate with the admin
 * token. No provider calls and no recall promotion happen here.
 */
export async function submitCandidates(
  plan: CandidatePlan,
  options: CandidateSubmitOptions,
  deps: { send?: Sender } = {},
): Promise<CandidateSubmitResult> {
  if (options.approval !== true) {
    throw new ImportError(
      "approval-required",
      "Candidate submission requires explicit approval for this run",
    );
  }
  const caps = candidateCapsSchema.safeParse(options.caps);
  if (!caps.success) {
    throw new ImportError(
      "caps-required",
      "Candidate submission requires maxCandidates and maxChars within hard limits",
    );
  }
  if (!options.token) {
    throw new ImportError(
      "token-required",
      "Candidate submission requires CHAMBER_MEMORY_ADMIN_TOKEN",
    );
  }
  const chars = plan.candidates.reduce((total, item) => total + item.chars, 0);
  if (
    plan.candidates.length > caps.data.maxCandidates ||
    chars > caps.data.maxChars
  ) {
    throw new ImportError(
      "caps-exceeded",
      "Candidate plan exceeds the approved caps",
    );
  }

  const send =
    deps.send ??
    memoryClient(loopbackUrl(String(options.endpoint)), options.token);
  const ack = z
    .object({
      accepted: z.boolean().optional(),
      deduplicated: z.boolean().optional(),
    })
    .refine(
      (value) =>
        value.accepted !== undefined || value.deduplicated !== undefined,
      "missing acknowledgement",
    );
  const result: CandidateSubmitResult = {
    sent: 0,
    accepted: 0,
    deduplicated: 0,
    failed: 0,
    entries: [],
  };

  for (const item of plan.candidates) {
    try {
      const response = ack.safeParse(
        await send("import/candidate", item.request, 1_500),
      );
      if (!response.success) throw new Error("invalid response");
      const accepted = response.data.accepted ?? !response.data.deduplicated;
      result.sent++;
      if (accepted) {
        result.accepted++;
        result.entries.push({
          ordinal: item.ordinal,
          originalId: item.originalId,
          version: item.version,
          disposition: "accepted",
        });
      } else {
        result.deduplicated++;
        result.entries.push({
          ordinal: item.ordinal,
          originalId: item.originalId,
          version: item.version,
          disposition: "deduplicated",
        });
      }
    } catch {
      result.failed++;
      result.entries.push({
        ordinal: item.ordinal,
        originalId: item.originalId,
        version: item.version,
        disposition: "failed",
      });
      if (options.stopOnError !== false) {
        result.stopped = "failure";
        break;
      }
    }
  }
  return result;
}
