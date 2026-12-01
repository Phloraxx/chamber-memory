import { randomUUID } from "node:crypto";
import {
  lstatSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type {
  CandidateLedgerEntry,
  CandidatePlan,
  CandidateSubmitResult,
  CanonicalVerification,
  PlannedCandidate,
} from "./canonical.js";
import type { LegacyCandidate, MnemosyneInventory } from "./mnemosyne.js";
import {
  type Caps,
  ImportError,
  type ImportPlan,
  type LedgerEntry,
  type ScopeMap,
  type SubmitResult,
} from "./schema.js";

export type ReportTurn = {
  ordinal: number;
  source: string;
  session: string;
  message: string;
  project?: string;
  time: string;
  chars: number;
  hash: string;
};

export type CanonicalReport = {
  verification: CanonicalVerification;
  counts: CandidatePlan["counts"];
  candidates: Array<Omit<PlannedCandidate, "request">>;
  ledger: CandidateLedgerEntry[];
  byReason: Record<string, number>;
  submission?: CandidateSubmitResult;
};

export type ImportReport = {
  version: 1;
  generatedAt: string;
  mode: "dry-run" | "execute";
  source:
    | "opencode"
    | "mnemosyne"
    | "canonical-facts"
    | "mnemosyne-evidence"
    | "mixed";
  scopeMap: ScopeMap;
  caps?: Caps;
  plan: {
    sessions: ImportPlan["sessions"];
    counts: ImportPlan["counts"];
    planned: number;
    turns: ReportTurn[];
  };
  ledger: LedgerEntry[];
  byReason: Record<string, number>;
  submission?: SubmitResult;
  mnemosyne?: { inventory: MnemosyneInventory; candidates: LegacyCandidate[] };
  canonical?: CanonicalReport;
  warnings: string[];
  privacy: { containsText: false; note: string };
};

export type ReportInput = {
  plan: ImportPlan;
  mode: "dry-run" | "execute";
  scopeMap: ScopeMap;
  caps?: Caps;
  submission?: SubmitResult;
  mnemosyne?: { inventory: MnemosyneInventory; candidates: LegacyCandidate[] };
  canonical?: {
    plan: CandidatePlan;
    submission?: CandidateSubmitResult;
    legacyEvidence?: boolean;
  };
  now?: string;
};

export function buildReport(input: ReportInput): ImportReport {
  const byReason: Record<string, number> = {};
  for (const entry of input.plan.ledger)
    byReason[entry.reason] = (byReason[entry.reason] ?? 0) + 1;

  const labels = new Set<string>();
  if (input.plan.sessions.length || input.plan.turns.length)
    labels.add("opencode");
  if (input.mnemosyne) labels.add("mnemosyne");
  if (input.canonical)
    labels.add(
      input.canonical.legacyEvidence ? "mnemosyne-evidence" : "canonical-facts",
    );
  const source =
    labels.size === 1 ? [...labels][0] : labels.size > 1 ? "mixed" : "opencode";
  const warnings = [
    "Turn and session text is never stored in this report; only hashes, lengths and source identifiers.",
    "Eligibility uses the same admission gate as live capture (secrets, instructions, hypotheticals, attachments and over-length text are excluded).",
    "Queued turns become learning jobs; extraction is model-mediated and may yield no facts. Counts here are not a fact estimate.",
  ];
  if (input.mnemosyne) {
    warnings.push(
      "Mnemosyne records are metadata-only candidates: derived facts/instructions/preferences are never enqueued or promoted as user assertions.",
      "Use the separate SQLite snapshot path to stage working/episodic content in quarantine.",
    );
  }
  if (input.canonical) {
    warnings.push(
      "Archive records are unverified candidates only: this importer makes no provider calls and never promotes them into recall or profile.",
      "Candidate body text is not stored in this report; only identifiers, timestamps, scopes, lengths and hashes.",
      "Naive rollback timestamps are treated as UTC (SQLite CURRENT_TIMESTAMP); date-only validity bounds expand to start/end of the UTC day.",
    );
  }

  const canonicalByReason: Record<string, number> = {};
  if (input.canonical) {
    for (const entry of input.canonical.plan.ledger) {
      canonicalByReason[entry.reason] =
        (canonicalByReason[entry.reason] ?? 0) + 1;
    }
  }

  return {
    version: 1,
    generatedAt: input.now ?? new Date().toISOString(),
    mode: input.mode,
    source: source as ImportReport["source"],
    scopeMap: input.scopeMap,
    ...(input.caps ? { caps: input.caps } : {}),
    plan: {
      sessions: input.plan.sessions,
      counts: input.plan.counts,
      planned: input.plan.turns.length,
      turns: input.plan.turns.map(({ ordinal, turn: value, chars, hash }) => ({
        ordinal,
        source: value.source,
        session: value.session,
        message: value.message,
        ...(value.project ? { project: value.project } : {}),
        time: value.time,
        chars,
        hash,
      })),
    },
    ledger: input.plan.ledger,
    byReason,
    ...(input.submission ? { submission: input.submission } : {}),
    ...(input.mnemosyne ? { mnemosyne: input.mnemosyne } : {}),
    ...(input.canonical
      ? {
          canonical: {
            verification: input.canonical.plan.verification,
            counts: input.canonical.plan.counts,
            candidates: input.canonical.plan.candidates.map(
              ({ request: _request, ...metadata }) => metadata,
            ),
            ledger: input.canonical.plan.ledger,
            byReason: canonicalByReason,
            ...(input.canonical.submission
              ? { submission: input.canonical.submission }
              : {}),
          },
        }
      : {}),
    warnings,
    privacy: {
      containsText: false,
      note: "Operator-private artifact. Keep outside the repository in a mode-0700 directory.",
    },
  };
}

export function privateReportPath(
  target: string,
  options: { repoRoot: string },
): string {
  const repoRoot = realpathSync(options.repoRoot);
  const absolute = resolve(target);
  const parent = dirname(absolute);
  let realParent: string;
  try {
    realParent = realpathSync(parent);
  } catch {
    throw new ImportError(
      "report-path-refused",
      "Create a private report directory first",
    );
  }
  const inside = relative(repoRoot, realParent);
  if (
    inside !== ".." &&
    !inside.startsWith(`..${sep}`) &&
    !isAbsolute(inside)
  ) {
    throw new ImportError(
      "report-path-refused",
      "Report must be written outside the repository",
    );
  }
  const dir = statSync(realParent);
  if (
    !dir.isDirectory() ||
    dir.mode & 0o077 ||
    dir.uid !== process.getuid?.()
  ) {
    throw new ImportError(
      "report-path-refused",
      "Report directory must be private (mode 0700)",
    );
  }
  const file = join(realParent, basename(absolute));
  try {
    const existing = lstatSync(file);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new ImportError(
        "report-path-refused",
        "Report target must be a regular file, not a link or directory",
      );
    }
  } catch (error) {
    if (error instanceof ImportError) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return file;
}

/** Atomically replace only the report entry, never write through a hard link. */
export function writePrivateReport(
  target: string,
  report: ImportReport,
  options: { repoRoot: string },
): string {
  const file = privateReportPath(target, options);
  const temporary = join(dirname(file), `.report-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
  return file;
}
