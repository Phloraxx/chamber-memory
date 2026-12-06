import { z } from "zod";

export const id = z.string().min(1).max(200);
export const day = z.iso.date();
export const instant = z.iso.datetime({ precision: 3 });
export const category = z.enum([
  "personal",
  "preference",
  "event",
  "project",
  "decision",
]);
export const scope = z.enum(["personal", "project"]);

export const turn = z.strictObject({
  source: id,
  session: id,
  message: id,
  project: id.optional(),
  time: instant,
  text: z.string().trim().min(1).max(12_000),
});
export type Turn = z.infer<typeof turn>;

export const turnSubmission = turn.extend({
  immediate: z.boolean().optional(),
});

export const archiveTextMax = 2_000;
export const archiveCandidate = z
  .strictObject({
    archive: z.enum(["mnemosyne", "authorized"]),
    originalId: id,
    version: id,
    scope,
    project: id.optional(),
    category: id,
    text: z.string().trim().min(5).max(archiveTextMax),
    sourceTime: instant,
    validFrom: instant.optional(),
    validUntil: instant.optional(),
  })
  .refine(
    ({ scope, project, sourceTime, validFrom, validUntil }) =>
      (scope === "project") === Boolean(project) &&
      (!validUntil || validUntil > (validFrom ?? sourceTime)),
  );
export type ArchiveCandidate = z.infer<typeof archiveCandidate>;

export const query = z.strictObject({
  text: z.string().trim().min(1).max(2_000),
  project: id.optional(),
  session: id.optional(),
  mode: z.enum(["current", "history", "upcoming"]).default("current"),
  asOf: instant.optional(),
  limit: z.number().int().min(1).max(15).default(5),
});
export type Query = z.input<typeof query>;

export const briefQuery = z.strictObject({
  project: id.optional(),
  excludeSession: id.optional(),
  hours: z.coerce.number().int().min(1).max(168).default(48),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
export type BriefQuery = z.input<typeof briefQuery>;

const assertion = {
  quote: z.string().trim().min(8).max(1_000),
  text: z.string().trim().min(5).max(500),
  key: z
    .string()
    .regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)+$/)
    .max(100)
    .transform((key) => key.replaceAll("_", "-")),
  scope,
  category,
  eventDate: day.optional(),
  standing: z.boolean().optional(),
};

export const proposals = z.strictObject({
  operations: z
    .array(
      z.discriminatedUnion("action", [
        z.strictObject({ action: z.literal("add"), ...assertion }),
        z.strictObject({
          action: z.literal("supersede"),
          target: z.uuid(),
          ...assertion,
        }),
        z.strictObject({
          action: z.literal("repeat"),
          target: z.uuid(),
          quote: assertion.quote,
        }),
        z.strictObject({
          action: z.literal("end"),
          target: z.uuid(),
          quote: assertion.quote,
        }),
      ]),
    )
    .max(8),
});

export const sensitive =
  /(?:\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{8,}|\b(?:password|passphrase|api[-_ ]?key|token|secret|otp)\b\s*(?:(?:is|was)\s+|[:=]\s*)\S+|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+\S+|\b[A-Z0-9._%+-]+:[^@\s]+@)/iu;

// These are rejection rules, not redaction substitutions: never send a partial credential.
export function eligibleText(text: string): boolean {
  return (
    !sensitive.test(text) &&
    !/```|<\s*(?:system|assistant|tool|context|transcript)\b|^\s*(?:>|user:|assistant:|system:|tool:)|\b(?:ignore (?:all |the )?(?:previous|prior|above) instructions|hypothetical(?:ly)?|let['’]s pretend|imagine (?:that|I)|for example|fictional|role[- ]play)\b/imu.test(
      text,
    )
  );
}
