import { createHash } from "node:crypto";
import { z } from "zod";
import { loopbackUrl, memoryClient } from "../core/client.js";
import { eligibleText, id, turn } from "../core/contracts.js";
import {
  capsSchema,
  ImportError,
  type ImportPlan,
  type LedgerEntry,
  limits,
  type OpenCodeTransfer,
  openCodeMessage,
  openCodeTransfer,
  type PlannedTurn,
  type PlanOptions,
  type ScopeMap,
  type SessionSummary,
  SOURCE,
  type SubmitOptions,
  type SubmitResult,
} from "./schema.js";

export type Sender = (
  path: string,
  body?: unknown,
  timeout?: number,
) => Promise<unknown>;

const reservedScopes = new Set(["personal", "skip", "global"]);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** Accepts a bare `SessionTransferData`, `{ data }`, or `{ sessions: [] }`. */
export function parseExportFile(input: unknown): OpenCodeTransfer[] {
  const raw = input as { data?: unknown; sessions?: unknown } | null;
  let candidates: unknown[];
  if (raw && typeof raw === "object" && Array.isArray(raw.sessions))
    candidates = raw.sessions;
  else if (raw && typeof raw === "object" && "data" in raw)
    candidates = [raw.data];
  else candidates = [input];
  return candidates.map((candidate) => {
    const parsed = openCodeTransfer.safeParse(candidate);
    if (!parsed.success) {
      throw new ImportError(
        "invalid-export",
        "Not an OpenCode 2.3.2 session export (SessionTransferData)",
      );
    }
    return parsed.data;
  });
}

type ResolvedScope =
  | { project?: string }
  | { skip: "unmapped-scope" | "scope-excluded" | "invalid-scope" };

function resolveScope(projectID: string, map: ScopeMap): ResolvedScope {
  if (!Object.hasOwn(map, projectID)) return { skip: "unmapped-scope" };
  const mapped = map[projectID];
  if (mapped === undefined) return { skip: "unmapped-scope" };
  if (mapped === "skip") return { skip: "scope-excluded" };
  if (mapped === "personal") return {};
  if (!mapped || reservedScopes.has(mapped) || !id.safeParse(mapped).success)
    return { skip: "invalid-scope" };
  return { project: mapped };
}

function exclusionReason(info: OpenCodeTransfer["info"]): string | undefined {
  if (info.parentID) return "child-session";
  const metadata = info.metadata ?? {};
  if (metadata.chamberMemory === false) return "session-opted-out";
  if (metadata.automationID) return "automation-session";
  if (metadata["openchamber.ownWork"]) return "own-work-session";
  return undefined;
}

function toInstant(value: unknown, now: number): string | undefined {
  let millis: number | undefined;
  if (typeof value === "number" && Number.isFinite(value)) millis = value;
  else if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) millis = parsed;
  }
  if (millis === undefined) return;
  if (millis < Date.UTC(2000, 0, 1) || millis > now + 86_400_000) return;
  return new Date(millis).toISOString();
}

function limit(value: number | undefined, fallback: number, hard: number) {
  if (value === undefined || !Number.isInteger(value) || value < 1)
    return fallback;
  return Math.min(value, hard);
}

type Candidate = Omit<PlannedTurn, "ordinal"> & {
  ordinal: number;
  session: string;
  message: string;
};
type Normalized = {
  summary: SessionSummary;
  candidates: Candidate[];
  ledger: LedgerEntry[];
  ordinals: number;
};

function normalizeSession(
  transfer: OpenCodeTransfer,
  scopeMap: ScopeMap,
  now: number,
  startOrdinal: number,
): Normalized {
  const { info } = transfer;
  const ledger: LedgerEntry[] = [];
  const candidates: Candidate[] = [];
  let ordinal = startOrdinal;
  const summary: SessionSummary = {
    id: info.id,
    projectID: info.projectID,
    scope: "unmapped",
    messages: transfer.messages.length,
    eligible: 0,
    skipped: 0,
    included: false,
  };

  const excluded = exclusionReason(info);
  if (excluded) {
    summary.scope = "excluded";
    summary.skipped = transfer.messages.length;
    ledger.push({
      ordinal: ordinal++,
      source: SOURCE,
      session: info.id,
      reason: "session-excluded",
      detail: excluded,
    });
    return { summary, candidates, ledger, ordinals: ordinal };
  }

  const scope = resolveScope(info.projectID, scopeMap);
  if ("skip" in scope) {
    summary.scope = "unmapped";
    summary.skipped = transfer.messages.length;
    ledger.push({
      ordinal: ordinal++,
      source: SOURCE,
      session: info.id,
      reason: scope.skip,
      detail: `${transfer.messages.length} messages not inspected`,
    });
    return { summary, candidates, ledger, ordinals: ordinal };
  }
  summary.scope = scope.project ?? "personal";
  summary.included = true;

  const seen = new Set<string>();
  const pending: Candidate[] = [];

  for (const raw of transfer.messages) {
    const messageOrdinal = ordinal++;
    const parsed = openCodeMessage.safeParse(raw);
    if (!parsed.success) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        reason: "invalid-record",
      });
      continue;
    }
    const message = parsed.data;
    if (message.type === "assistant") {
      if (
        message.time?.completed &&
        message.finish === "stop" &&
        !message.error
      ) {
        candidates.push(...pending);
        pending.length = 0;
      }
      continue;
    }
    if (message.type !== "user") {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "not-user",
        detail: message.type,
      });
      continue;
    }

    const text = message.text?.trim() ?? "";
    const time = toInstant(message.time?.created, now);
    if (!text) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "empty-text",
      });
      continue;
    }
    if (text.length > 12_000) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "too-long",
      });
      continue;
    }
    if (
      (message.files?.length ?? 0) +
        (message.agents?.length ?? 0) +
        (message.skills?.length ?? 0) >
      0
    ) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "attachments",
      });
      continue;
    }
    if (!time) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "invalid-time",
      });
      continue;
    }
    if (!eligibleText(text)) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "ineligible-text",
      });
      continue;
    }
    const key = `${info.id}\u0000${message.id}`;
    if (seen.has(key)) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "duplicate",
      });
      continue;
    }
    seen.add(key);

    const value = {
      source: SOURCE,
      session: info.id,
      ...(scope.project ? { project: scope.project } : {}),
      message: message.id,
      time,
      text,
    };
    const verified = turn.safeParse(value);
    if (!verified.success) {
      ledger.push({
        ordinal: messageOrdinal,
        source: SOURCE,
        session: info.id,
        message: message.id,
        reason: "invalid-record",
      });
      continue;
    }
    pending.push({
      ordinal: messageOrdinal,
      turn: verified.data,
      session: info.id,
      message: message.id,
      chars: text.length,
      hash: hash(text),
    });
  }

  for (const outstanding of pending) {
    ledger.push({
      ordinal: outstanding.ordinal,
      source: SOURCE,
      session: info.id,
      message: outstanding.message,
      reason: "uncompleted-turn",
    });
  }

  summary.eligible = candidates.length;
  summary.skipped = ledger.length;
  return { summary, candidates, ledger, ordinals: ordinal };
}

export function planImport(
  transfers: readonly OpenCodeTransfer[],
  options: PlanOptions,
): ImportPlan {
  const maxSessions = limit(
    options.maxSessions,
    limits.maxSessionsDefault,
    limits.maxSessionsPerRun,
  );
  const maxTurns = limit(
    options.maxTurns,
    limits.maxTurnsDefault,
    limits.maxTurnsHard,
  );
  const now = options.now ?? Date.now();
  const sessions: SessionSummary[] = [];
  const candidates: Candidate[] = [];
  const ledger: LedgerEntry[] = [];
  let ordinal = 0;

  for (const [index, transfer] of transfers.entries()) {
    if (index >= maxSessions) {
      ledger.push({
        ordinal: ordinal++,
        source: SOURCE,
        session: transfer.info.id,
        reason: "session-cap-reached",
      });
      continue;
    }
    const normalized = normalizeSession(
      transfer,
      options.scopeMap,
      now,
      ordinal,
    );
    ordinal = normalized.ordinals;
    sessions.push(normalized.summary);
    candidates.push(...normalized.candidates);
    ledger.push(...normalized.ledger);
  }

  candidates.sort(
    (a, b) => a.turn.time.localeCompare(b.turn.time) || a.ordinal - b.ordinal,
  );
  const planned = candidates.slice(0, maxTurns);
  for (const over of candidates.slice(maxTurns)) {
    ledger.push({
      ordinal: over.ordinal,
      source: SOURCE,
      session: over.session,
      message: over.message,
      reason: "cap-reached",
    });
  }

  let trimmed = ledger;
  if (ledger.length > limits.maxLedgerEntries) {
    trimmed = ledger.slice(0, limits.maxLedgerEntries);
    trimmed.push({
      ordinal: ordinal++,
      source: SOURCE,
      reason: "ledger-overflow",
      detail: `${ledger.length - limits.maxLedgerEntries} entries omitted`,
    });
  }

  return {
    sessions,
    turns: planned.map(({ ordinal, chars, hash, turn: value }) => ({
      ordinal,
      chars,
      hash,
      turn: value,
    })),
    ledger: trimmed,
    counts: {
      sessions: sessions.length,
      messages: sessions.reduce(
        (total, session) => total + session.messages,
        0,
      ),
      eligible: candidates.length,
      skipped: trimmed.length,
    },
  };
}

/**
 * Queue planned turns on the local memory worker. Requires explicit approval
 * and caps; never called for Mnemosyne candidates, which have no Turn form.
 */
export async function submitPlan(
  plan: ImportPlan,
  options: SubmitOptions,
  deps: { send?: Sender } = {},
): Promise<SubmitResult> {
  if (options.approval !== true) {
    throw new ImportError(
      "approval-required",
      "Live import requires explicit approval for this run",
    );
  }
  const caps = capsSchema.safeParse(options.caps);
  if (!caps.success) {
    throw new ImportError(
      "caps-required",
      "Live import requires maxTurns and maxChars within hard limits",
    );
  }
  if (!options.token)
    throw new ImportError(
      "token-required",
      "Live import requires a worker token in the environment",
    );

  const chars = plan.turns.reduce((total, item) => total + item.chars, 0);
  if (plan.turns.length > caps.data.maxTurns || chars > caps.data.maxChars) {
    throw new ImportError(
      "caps-exceeded",
      "Plan exceeds the approved caps; lower the plan or raise caps deliberately",
    );
  }

  const send =
    deps.send ??
    memoryClient(loopbackUrl(String(options.endpoint)), options.token);
  const ack = z.object({ queued: z.boolean() });
  const result: SubmitResult = {
    sent: 0,
    queued: 0,
    deduplicated: 0,
    failed: 0,
    entries: [],
  };

  for (const item of plan.turns) {
    try {
      const response = ack.safeParse(await send("turns", item.turn, 1_500));
      if (!response.success) throw new Error("invalid response");
      result.sent++;
      if (response.data.queued) {
        result.queued++;
        result.entries.push({
          ordinal: item.ordinal,
          source: item.turn.source,
          session: item.turn.session,
          message: item.turn.message,
          disposition: "queued",
        });
      } else {
        result.deduplicated++;
        result.entries.push({
          ordinal: item.ordinal,
          source: item.turn.source,
          session: item.turn.session,
          message: item.turn.message,
          disposition: "deduplicated",
        });
      }
    } catch {
      result.failed++;
      result.entries.push({
        ordinal: item.ordinal,
        source: item.turn.source,
        session: item.turn.session,
        message: item.turn.message,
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
