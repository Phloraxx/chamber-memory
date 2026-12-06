import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  parseCanonicalFacts,
  parseOwnerScopes,
  planCandidateImport,
  submitCandidates,
} from "./canonical.js";
import { legacyQuarantineOwner, readLegacyEvidence } from "./legacy-sqlite.js";
import {
  buildLegacyCandidates,
  classifyMnemosyneCatalog,
} from "./mnemosyne.js";
import {
  openChamberImportOwner,
  parseOpenChamberMemory,
} from "./openchamber.js";
import { parseExportFile, planImport, submitPlan } from "./opencode.js";
import {
  buildReport,
  privateReportPath,
  writePrivateReport,
} from "./report.js";
import { type Caps, ImportError, limits, type ScopeMap } from "./schema.js";

const scopeMapSchema = z.record(
  z.string().min(1).max(200),
  z.string().max(200),
);

const usage = `Chamber Memory historical import (dry-run by default)

  node dist/import/cli.js --export session.json --scopes scopes.json [--report out.json]
  node dist/import/cli.js --export session.json --scopes scopes.json \\
    --execute --approve --max-turns 100 --max-chars 200000 --report out.json
  node dist/import/cli.js --canonical-facts canonical-facts.json \\
    --owner-scopes owners.json --report out.json
  node dist/import/cli.js --canonical-facts canonical-facts.json \\
    --owner-scopes owners.json --execute --approve \\
    --max-candidates 100 --max-chars 200000 --report out.json
  node dist/import/cli.js --mnemosyne-catalog catalog.json \\
    [--mnemosyne-candidates candidates.json] --report out.json
  node dist/import/cli.js --mnemosyne-evidence-db backup.db \\
    --legacy-archive-id snapshot-name --legacy-project archive-quarantine --report out.json
  node dist/import/cli.js --openchamber-memory ~/.config/openchamber/memory.json \\
    [--openchamber-project <id>] --report out.json

Options:
  --export <path>              OpenCode 2.3.2 SessionTransferData export (repeatable)
  --scopes <path>              JSON map: projectID -> project id | "personal" | "skip"
  --canonical-facts <path>     Mnemosyne rollback canonical-facts.json
  --owner-scopes <path>        JSON map: owner_id -> { scope: "personal"|"project", project? }
  --report <path>              Operator-private report (outside the repository, 0700 dir)
  --execute                    Submit eligible inputs (requires --approve and caps)
  --approve                    Explicit approval for this live run
  --max-turns <n>              OpenCode turn cap (hard limit ${limits.maxTurnsHard})
  --max-candidates <n>         Canonical candidate cap (hard limit 5000)
  --max-chars <n>              Plan/send character cap (hard limit ${limits.maxCharsHard})
  --max-sessions <n>           Session cap (hard limit ${limits.maxSessionsPerRun})
  --mnemosyne-catalog <path>   Metadata-only table inventory (no row content)
  --mnemosyne-candidates <path> Metadata-only legacy candidates (advisory, never promoted)
  --mnemosyne-evidence-db <path> Static SQLite backup: working/episodic rows only
  --legacy-archive-id <id>     Stable, distinct namespace per authorized backup family
  --legacy-project <id>        Explicit private quarantine scope for unverified rows
  --openchamber-memory <path>  OpenChamber memory.json file (dry-run by default)
  --openchamber-project <id>   Target project ID for OpenChamber entries (omit for personal)

Live turns use CHAMBER_MEMORY_TOKEN; canonical candidates use
CHAMBER_MEMORY_ADMIN_TOKEN. Both require a loopback CHAMBER_MEMORY_URL and --report.
Canonical facts are submitted as unverified candidates; no provider calls or recall promotion.
`;

function readJson(
  path: string,
  code:
    | "invalid-export"
    | "invalid-inventory"
    | "invalid-options"
    | "invalid-scopes"
    | "invalid-owner-map"
    | "invalid-canonical-facts",
) {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path);
  } catch {
    throw new ImportError(code, `${path} is not readable`);
  }
  if (!stat.isFile())
    throw new ImportError(code, `${path} is not a regular file`);
  if (stat.size > limits.maxExportBytes)
    throw new ImportError(
      code,
      `${path} exceeds ${limits.maxExportBytes} bytes`,
    );
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    throw new ImportError(code, `${path} is not valid JSON`);
  }
}

function integer(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ImportError(
      "invalid-options",
      `--${name} must be a positive integer`,
    );
  }
  return parsed;
}

function list(value: unknown): string[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

export type CliOptions = {
  repoRoot?: string;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
};

export async function runCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  options: CliOptions = {},
): Promise<number> {
  const out =
    options.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const fail =
    options.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        export: { type: "string", multiple: true },
        scopes: { type: "string" },
        report: { type: "string" },
        execute: { type: "boolean" },
        approve: { type: "boolean" },
        "max-turns": { type: "string" },
        "max-chars": { type: "string" },
        "max-sessions": { type: "string" },
        "mnemosyne-catalog": { type: "string" },
        "mnemosyne-candidates": { type: "string" },
        "mnemosyne-evidence-db": { type: "string" },
        "legacy-archive-id": { type: "string" },
        "legacy-project": { type: "string" },
        "openchamber-memory": { type: "string" },
        "openchamber-project": { type: "string" },
        "canonical-facts": { type: "string" },
        "owner-scopes": { type: "string" },
        "max-candidates": { type: "string" },
        help: { type: "boolean" },
      },
    });
  } catch {
    fail(usage);
    return 2;
  }
  const values = parsed.values as Record<
    string,
    string | boolean | string[] | undefined
  >;
  if (values.help === true) {
    out(usage);
    return 0;
  }

  try {
    const exportPaths = list(values.export);
    const canonicalPath = values["canonical-facts"];
    const hasCanonical = typeof canonicalPath === "string";
    const evidencePath = values["mnemosyne-evidence-db"];
    const hasEvidence = typeof evidencePath === "string";
    const openChamberPath = values["openchamber-memory"];
    const hasOpenChamber = typeof openChamberPath === "string";
    const hasCandidates = hasCanonical || hasEvidence || hasOpenChamber;
    const mode = values.execute === true ? "execute" : "dry-run";
    const reportOptions = {
      repoRoot: options.repoRoot ?? resolve(process.cwd()),
    };
    if (mode === "execute" && values.approve !== true) {
      throw new ImportError(
        "approval-required",
        "Live import requires explicit approval for this run",
      );
    }
    if (
      (hasEvidence || hasOpenChamber) &&
      (hasCanonical || exportPaths.length || (hasEvidence && hasOpenChamber))
    ) {
      throw new ImportError(
        "invalid-options",
        "Run each legacy or OpenChamber import in its own batch",
      );
    }
    if (mode === "execute" && exportPaths.length === 0 && !hasCandidates) {
      throw new ImportError(
        "invalid-options",
        "Live import needs --export, --canonical-facts, --mnemosyne-evidence-db or --openchamber-memory",
      );
    }
    if (
      (mode === "execute" || hasCandidates) &&
      typeof values.report !== "string"
    ) {
      throw new ImportError(
        "invalid-options",
        "Live and legacy imports require --report for an auditable artifact",
      );
    }
    if (hasCanonical && typeof values["owner-scopes"] !== "string") {
      throw new ImportError(
        "invalid-owner-map",
        "Canonical facts require --owner-scopes with an explicit owner mapping",
      );
    }
    const reportTarget =
      typeof values.report === "string"
        ? privateReportPath(values.report, reportOptions)
        : undefined;
    if (
      typeof values["mnemosyne-candidates"] === "string" &&
      typeof values.report !== "string"
    ) {
      throw new ImportError(
        "invalid-options",
        "Legacy candidates require --report (operator-private artifact)",
      );
    }

    const scopesPath = values.scopes;
    if (exportPaths.length > 0 && typeof scopesPath !== "string") {
      throw new ImportError(
        "invalid-scopes",
        "Provide --scopes with an explicit projectID mapping",
      );
    }
    let scopeMap: ScopeMap = {};
    if (typeof scopesPath === "string") {
      const scopes = scopeMapSchema.safeParse(
        readJson(scopesPath, "invalid-scopes"),
      );
      if (!scopes.success)
        throw new ImportError(
          "invalid-scopes",
          "Scopes must map project IDs to strings",
        );
      scopeMap = scopes.data;
    }

    const transfers = exportPaths.flatMap((path) =>
      parseExportFile(readJson(path, "invalid-export")),
    );
    const maxTurns = integer(values["max-turns"], "max-turns");
    const maxSessions = integer(values["max-sessions"], "max-sessions");
    const plan = planImport(transfers, {
      scopeMap,
      ...(maxTurns ? { maxTurns } : {}),
      ...(maxSessions ? { maxSessions } : {}),
    });

    let candidatePlan: ReturnType<typeof planCandidateImport> | undefined;
    const maxCandidates = integer(values["max-candidates"], "max-candidates");
    if (typeof canonicalPath === "string") {
      const records = parseCanonicalFacts(
        readJson(canonicalPath, "invalid-canonical-facts"),
      );
      const ownerScopes = parseOwnerScopes(
        readJson(String(values["owner-scopes"]), "invalid-owner-map"),
      );
      candidatePlan = planCandidateImport(records, {
        ownerScopes,
        ...(maxCandidates ? { maxCandidates } : {}),
      });
    }
    if (hasEvidence) {
      const archiveId = values["legacy-archive-id"];
      const project = values["legacy-project"];
      if (typeof archiveId !== "string" || typeof project !== "string") {
        throw new ImportError(
          "invalid-options",
          "Legacy evidence requires --legacy-archive-id and --legacy-project",
        );
      }
      const ownerScopes = parseOwnerScopes({
        [legacyQuarantineOwner]: { scope: "project", project },
      });
      candidatePlan = planCandidateImport(
        readLegacyEvidence(evidencePath, archiveId),
        {
          ownerScopes,
          maxCandidates,
        },
      );
    }
    if (hasOpenChamber) {
      const ocProject = values["openchamber-project"];
      const ownerScopes = parseOwnerScopes({
        [openChamberImportOwner]:
          typeof ocProject === "string" && ocProject.length > 0
            ? { scope: "project", project: ocProject }
            : { scope: "personal" },
      });
      candidatePlan = planCandidateImport(
        parseOpenChamberMemory(readJson(openChamberPath, "invalid-export")),
        {
          ownerScopes,
          ...(maxCandidates ? { maxCandidates } : {}),
        },
      );
    }

    const catalogPath = values["mnemosyne-catalog"];
    const candidatesPath = values["mnemosyne-candidates"];
    let mnemosyne:
      | {
          inventory: ReturnType<typeof classifyMnemosyneCatalog>;
          candidates: ReturnType<typeof buildLegacyCandidates>;
        }
      | undefined;
    if (typeof catalogPath === "string" || typeof candidatesPath === "string") {
      const inventory =
        typeof catalogPath === "string"
          ? classifyMnemosyneCatalog(readJson(catalogPath, "invalid-inventory"))
          : classifyMnemosyneCatalog({ tables: [] });
      let candidates: ReturnType<typeof buildLegacyCandidates> = [];
      if (typeof candidatesPath === "string") {
        const raw = readJson(candidatesPath, "invalid-inventory");
        const records = Array.isArray(raw)
          ? raw
          : (raw as { candidates?: unknown }).candidates;
        if (!Array.isArray(records))
          throw new ImportError(
            "invalid-inventory",
            "Candidates must be an array",
          );
        candidates = buildLegacyCandidates(records);
      }
      mnemosyne = { inventory, candidates };
    }

    let caps: Caps | undefined;
    let submission: Awaited<ReturnType<typeof submitPlan>> | undefined;
    let candidateCaps: { maxCandidates: number; maxChars: number } | undefined;
    let candidateSubmission:
      | Awaited<ReturnType<typeof submitCandidates>>
      | undefined;
    if (mode === "execute") {
      const maxChars = integer(values["max-chars"], "max-chars");
      if (exportPaths.length > 0) {
        if (!maxTurns || !maxChars) {
          throw new ImportError(
            "caps-required",
            "Live turn import requires --max-turns and --max-chars",
          );
        }
        caps = { maxTurns, maxChars };
        submission = await submitPlan(plan, {
          endpoint: env.CHAMBER_MEMORY_URL ?? "http://127.0.0.1:4771",
          token: env.CHAMBER_MEMORY_TOKEN ?? "",
          approval: values.approve === true,
          caps,
        });
      }
      if (candidatePlan) {
        if (!maxCandidates || !maxChars) {
          throw new ImportError(
            "caps-required",
            "Live candidate import requires --max-candidates and --max-chars",
          );
        }
        candidateCaps = { maxCandidates, maxChars };
        candidateSubmission = await submitCandidates(candidatePlan, {
          endpoint: env.CHAMBER_MEMORY_URL ?? "http://127.0.0.1:4771",
          token: env.CHAMBER_MEMORY_ADMIN_TOKEN ?? "",
          approval: values.approve === true,
          caps: candidateCaps,
        });
      }
    }

    const report = buildReport({
      plan,
      mode,
      scopeMap,
      ...(caps ? { caps } : {}),
      ...(submission ? { submission } : {}),
      ...(mnemosyne ? { mnemosyne } : {}),
      ...(candidatePlan
        ? {
            canonical: {
              plan: candidatePlan,
              ...(hasEvidence ? { legacyEvidence: true } : {}),
              ...(candidateSubmission
                ? { submission: candidateSubmission }
                : {}),
            },
          }
        : {}),
    });
    const reportPath = reportTarget
      ? writePrivateReport(reportTarget, report, reportOptions)
      : undefined;

    out(
      JSON.stringify(
        {
          mode,
          source: report.source,
          planned: report.plan.planned,
          eligible: report.plan.counts.eligible,
          skipped: report.plan.counts.skipped,
          byReason: report.byReason,
          ...(submission
            ? {
                queued: submission.queued,
                deduplicated: submission.deduplicated,
                failed: submission.failed,
              }
            : {}),
          ...(mnemosyne
            ? {
                mnemosyne: mnemosyne.inventory.counts,
                candidates: mnemosyne.candidates.length,
              }
            : {}),
          ...(candidatePlan
            ? {
                canonical: {
                  records: candidatePlan.counts.records,
                  eligible: candidatePlan.counts.eligible,
                  planned: candidatePlan.candidates.length,
                  skipped: candidatePlan.counts.skipped,
                  byReason: report.canonical?.byReason,
                  ...(candidateSubmission
                    ? {
                        accepted: candidateSubmission.accepted,
                        deduplicated: candidateSubmission.deduplicated,
                        failed: candidateSubmission.failed,
                      }
                    : {}),
                },
              }
            : {}),
          report: reportPath ?? null,
          skippedSample: report.ledger
            .slice(0, 10)
            .map(({ ordinal, session, message, reason }) => ({
              ordinal,
              session,
              message,
              reason,
            })),
          ...(candidatePlan
            ? {
                canonicalSample: candidatePlan.ledger
                  .slice(0, 10)
                  .map(({ ordinal, originalId, version, reason }) => ({
                    ordinal,
                    originalId,
                    version,
                    reason,
                  })),
              }
            : {}),
        },
        null,
        2,
      ),
    );
    return 0;
  } catch (error) {
    if (error instanceof ImportError) {
      fail(`${error.code}: ${error.message}`);
      return 2;
    }
    if (error instanceof z.ZodError) {
      fail("invalid-input: input did not match the expected metadata schema");
      return 1;
    }
    fail("import-failed");
    return 1;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
