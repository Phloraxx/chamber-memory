import { statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { archiveTextMax } from "../core/contracts.js";
import { type CanonicalFact, canonicalLimits } from "./canonical.js";
import { ImportError } from "./schema.js";

const tables = ["working_memory", "episodic_memory"] as const;
export const legacyQuarantineOwner = "legacy-snapshot-quarantine";

/** Read only a static backup; the legacy store does not prove user authorship. */
export function readLegacyEvidence(
  path: string,
  archiveId: string,
): CanonicalFact[] {
  if (!/^[a-zA-Z0-9_-]{1,40}$/u.test(archiveId)) {
    throw new ImportError(
      "invalid-options",
      "Use a stable legacy archive ID (1–40 letters, digits, underscores or hyphens)",
    );
  }
  const snapshot = resolve(path);
  if (
    !statSync(snapshot, { throwIfNoEntry: false })?.isFile() ||
    (statSync(`${snapshot}-wal`, { throwIfNoEntry: false })?.size ?? 0) > 0
  ) {
    throw new ImportError(
      "invalid-inventory",
      "Use a static SQLite backup without a nonempty WAL",
    );
  }
  const url = pathToFileURL(snapshot);
  url.searchParams.set("immutable", "1");
  const db = new DatabaseSync(url, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF");
    const records: CanonicalFact[] = [];
    for (const table of tables) {
      if (
        !db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?",
          )
          .get(table)
      )
        throw new ImportError(
          "invalid-inventory",
          `Legacy SQLite backup is missing ${table}`,
        );
      const rows = db
        .prepare(`
        SELECT CASE WHEN typeof(id) = 'text' AND length(id) BETWEEN 1 AND 100 THEN id END AS id,
          CASE WHEN length(content) <= ? THEN content END AS content,
          length(content) > ? AS oversized, timestamp, created_at, valid_until
        FROM ${table} ORDER BY id LIMIT ?
      `)
        .all(
          archiveTextMax,
          archiveTextMax,
          canonicalLimits.maxRecords - records.length + 1,
        );
      for (const row of rows) {
        const id =
          typeof row.id === "string" ? `${archiveId}/${table}/${row.id}` : "";
        const time =
          typeof row.timestamp === "string" ? row.timestamp : row.created_at;
        records.push({
          id,
          body: row.oversized
            ? "x".repeat(archiveTextMax + 1)
            : typeof row.content === "string"
              ? row.content
              : "",
          category: table,
          confidence: 0,
          created_at: typeof time === "string" ? time : "",
          name: "",
          owner_id: legacyQuarantineOwner,
          source: table,
          valid_from: typeof time === "string" ? time : "",
          valid_until:
            typeof row.valid_until === "string" ? row.valid_until : null,
          version: "1",
          writer_home: "",
          writer_id: "",
        });
      }
    }
    if (records.length > canonicalLimits.maxRecords)
      throw new ImportError(
        "invalid-inventory",
        "Legacy SQLite backup exceeds the 5,000-row scan cap",
      );
    return records;
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError(
      "invalid-inventory",
      "Unrecognized or unreadable legacy SQLite snapshot",
    );
  } finally {
    db.close();
  }
}
