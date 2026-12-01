import { describeReason } from "./config.js";

/**
 * Host-drawn Work Status section (openchamber SDK status view v1).
 * Every field here is validated by the host with guestStatusViewSchema.
 */

const number = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

export function summarizeQueue(rows) {
  const totals = { pending: 0, running: 0, failed: 0, done: 0 };
  if (!Array.isArray(rows)) return totals;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const count = number(row.count);
    if (row.status === "pending") totals.pending += count;
    else if (row.status === "running") totals.running += count;
    else if (row.status === "failed") totals.failed += count;
    else if (row.status === "done") totals.done += count;
  }
  return totals;
}

const badge = (label, tone) => ({ label: label.slice(0, 60), tone });

export function statusView({ provision, health, queue, profileCount }) {
  const rows = [];
  const workerDot =
    health === "up" ? "success" : health === "down" ? "error" : "muted";
  rows.push({
    kind: "line",
    id: "worker",
    label: "Worker",
    dot: workerDot,
    value: health === "up" ? "up" : health === "down" ? "down" : "unknown",
  });

  if (!provision.ok) {
    rows.push({
      kind: "note",
      id: "provision",
      text: `Admin token ${describeReason(provision.reason)}. See extension/README.md.`.slice(
        0,
        300,
      ),
      tone: "warning",
    });
  }

  if (health === "up" && provision.ok) {
    const totals = summarizeQueue(queue);
    rows.push({
      kind: "line",
      id: "queue",
      label: "Queue",
      value: `${totals.pending} pending`,
      badge:
        totals.failed > 0
          ? badge(`${totals.failed} failed`, "error")
          : totals.running > 0
            ? badge(`${totals.running} running`, "info")
            : badge("idle", "neutral"),
    });
    if (profileCount !== null) {
      rows.push({
        kind: "line",
        id: "profile",
        label: "Profile",
        value: `${number(profileCount)} facts`,
        tooltip: "Standing personal facts shown in the panel profile",
      });
    }
  }

  rows.push({
    kind: "note",
    id: "scope",
    text: "Open the panel to review dreams, correct a fact, or forget it.",
    tone: "muted",
  });

  return {
    rows: rows.slice(0, 16),
    controls: [{ kind: "button", id: "refresh", label: "Refresh" }],
  };
}
