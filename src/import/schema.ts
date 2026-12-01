import { z } from "zod";
import { id, turn } from "../core/contracts.js";

export const SOURCE = "opencode";

export const limits = {
  maxExportBytes: 20_000_000,
  maxMessagesPerSession: 50_000,
  maxSessionsPerRun: 50,
  maxSessionsDefault: 20,
  maxTurnsHard: 5_000,
  maxTurnsDefault: 500,
  maxCharsHard: 2_000_000,
  maxLedgerEntries: 2_000,
} as const;

/**
 * Admission rules for historical import. This is intentionally the same
 * `eligibleText` gate the live plugin applies before queueing a turn, so an
 * import cannot admit text that live capture would reject.
 */
export const skipReasons = [
  "not-user",
  "session-excluded",
  "session-cap-reached",
  "unmapped-scope",
  "scope-excluded",
  "invalid-scope",
  "invalid-record",
  "invalid-time",
  "empty-text",
  "too-long",
  "attachments",
  "ineligible-text",
  "uncompleted-turn",
  "duplicate",
  "cap-reached",
  "ledger-overflow",
] as const;
export type SkipReason = (typeof skipReasons)[number];

export const ledgerEntry = z.strictObject({
  ordinal: z.number().int().min(0),
  source: z.literal(SOURCE),
  session: id.optional(),
  message: id.optional(),
  reason: z.enum(skipReasons),
  detail: z.string().max(120).optional(),
});
export type LedgerEntry = z.infer<typeof ledgerEntry>;

export const plannedTurn = z.strictObject({
  ordinal: z.number().int().min(0),
  chars: z.number().int().min(1),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  turn: turn,
});
export type PlannedTurn = z.infer<typeof plannedTurn>;

export type SessionSummary = {
  id: string;
  projectID: string;
  /** Mapped project id, "personal", or "unmapped". */
  scope: string;
  messages: number;
  eligible: number;
  skipped: number;
  included: boolean;
};

export type ImportPlan = {
  sessions: SessionSummary[];
  turns: PlannedTurn[];
  ledger: LedgerEntry[];
  counts: {
    sessions: number;
    messages: number;
    eligible: number;
    skipped: number;
  };
};

export type ScopeMap = Record<string, string>;

export type NormalizeOptions = {
  /** Explicit projectID -> project id | "personal" | "skip". Required. */
  scopeMap: ScopeMap;
  /** Upper bound used to reject implausible source timestamps. */
  now?: number;
};

export type PlanOptions = NormalizeOptions & {
  maxSessions?: number;
  maxTurns?: number;
};

export type Caps = { maxTurns: number; maxChars: number };

export type SubmitOptions = {
  endpoint: string | URL;
  token: string;
  /** Must be exactly true. Explicit, per-run operator approval. */
  approval: boolean;
  caps: Caps;
  stopOnError?: boolean;
};

export type SubmitEntry = {
  ordinal: number;
  source: string;
  session: string;
  message: string;
  disposition: "queued" | "deduplicated" | "failed";
  detail?: string;
};

export type SubmitResult = {
  sent: number;
  queued: number;
  deduplicated: number;
  failed: number;
  stopped?: "failure" | "cap";
  entries: SubmitEntry[];
};

export const capsSchema = z.strictObject({
  maxTurns: z.number().int().min(1).max(limits.maxTurnsHard),
  maxChars: z.number().int().min(1).max(limits.maxCharsHard),
});

export class ImportError extends Error {
  constructor(
    readonly code:
      | "approval-required"
      | "caps-required"
      | "caps-exceeded"
      | "token-required"
      | "invalid-export"
      | "invalid-scopes"
      | "invalid-inventory"
      | "invalid-canonical-facts"
      | "invalid-owner-map"
      | "invalid-options"
      | "report-path-refused"
      | "candidate-content-refused",
    message: string,
  ) {
    super(message);
    this.name = "ImportError";
  }
}

/** Minimal OpenCode 2.3.2 `SessionTransferData` shape, tolerant of extra fields. */
export const openCodeTransfer = z.looseObject({
  info: z.looseObject({
    id,
    projectID: id,
    parentID: id.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    time: z.looseObject({ created: z.number() }),
  }),
  messages: z.array(z.unknown()).max(limits.maxMessagesPerSession),
});
export type OpenCodeTransfer = z.infer<typeof openCodeTransfer>;

export const openCodeMessage = z.looseObject({
  id,
  type: z.string().min(1).max(64),
  time: z
    .looseObject({
      created: z.union([z.number(), z.string()]),
      completed: z.number().optional(),
    })
    .optional(),
  text: z.string().optional(),
  files: z.array(z.unknown()).optional(),
  agents: z.array(z.unknown()).optional(),
  skills: z.array(z.unknown()).optional(),
  finish: z.string().optional(),
  error: z.unknown().optional(),
});
