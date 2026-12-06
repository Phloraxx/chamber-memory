import { z } from "zod";
import { archiveTextMax } from "../core/contracts.js";
import { type CanonicalFact, canonicalLimits } from "./canonical.js";
import { ImportError } from "./schema.js";

export const openChamberImportOwner = "openchamber-memory-import";

const openChamberEntry = z.looseObject({
  id: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(100_000),
  type: z.string().min(1).max(100).optional(),
  createdAt: z.number().finite().optional(),
  updatedAt: z.number().finite().optional(),
  flagged: z.boolean().optional(),
});

const openChamberMemoryFile = z.looseObject({
  version: z.number().int().min(1),
  entries: z.array(openChamberEntry).max(canonicalLimits.maxRecords),
});

function toIso(millis: number | undefined, fallback: number): string {
  const value =
    millis !== undefined && Number.isFinite(millis) && millis > 0
      ? millis
      : fallback;
  return new Date(value).toISOString();
}

/**
 * Parses OpenChamber's `memory.json` into unverified canonical archive candidates.
 * Flagged entries are excluded up front; secret/threat eligibility is enforced
 * downstream by `planCandidateImport`.
 */
export function parseOpenChamberMemory(
  input: unknown,
  clock = Date.now(),
): CanonicalFact[] {
  const parsed = openChamberMemoryFile.safeParse(input);
  if (!parsed.success) {
    throw new ImportError(
      "invalid-export",
      "Expected an OpenChamber memory.json file ({ version, entries })",
    );
  }
  const records: CanonicalFact[] = [];
  for (const entry of parsed.data.entries) {
    if (entry.flagged === true) continue;
    const createdAt = toIso(entry.createdAt, clock);
    const updatedAt = toIso(entry.updatedAt, Date.parse(createdAt));
    const combined = `${entry.title.trim()}: ${entry.body.trim()}`;
    const text =
      combined.length > archiveTextMax
        ? combined.slice(0, archiveTextMax)
        : combined;
    records.push({
      id: entry.id,
      version: updatedAt,
      owner_id: openChamberImportOwner,
      category: entry.type ?? "fact",
      name: entry.title.slice(0, 200),
      body: text,
      confidence: 1,
      source: "openchamber-memory.json",
      created_at: createdAt,
      valid_from: createdAt,
      valid_until: null,
      writer_home: "openchamber",
      writer_id: "openchamber",
    });
  }
  return records;
}
