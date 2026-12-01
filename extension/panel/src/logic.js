export const MODES = [
  { id: "current", label: "Current" },
  { id: "history", label: "History" },
  { id: "upcoming", label: "Upcoming" },
];

export function normalizeMode(value) {
  return MODES.some((mode) => mode.id === value) ? value : "current";
}

/** The worker stores project scope as "project:<id>"; personal facts have no project. */
export function factProject(scope) {
  return typeof scope === "string" &&
    scope.startsWith("project:") &&
    scope.length > 8
    ? scope.slice(8)
    : undefined;
}

export function searchRequest(text, mode) {
  const value = typeof text === "string" ? text.trim() : "";
  if (!value) return { ok: false, error: "Enter something to search for." };
  if (value.length > 2_000)
    return { ok: false, error: "Search text is too long (2 000 characters)." };
  return {
    ok: true,
    body: { text: value, mode: normalizeMode(mode), limit: 10 },
  };
}

export function validDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

/** Correction needs the fact text; the date is optional but must be a real day. */
export function correctionRequest(fact, text, eventDate) {
  const value = typeof text === "string" ? text.trim() : "";
  if (value.length < 5)
    return {
      ok: false,
      error: "Corrected text needs at least 5 characters.",
    };
  if (value.length > 500)
    return {
      ok: false,
      error: "Corrected text is too long (500 characters).",
    };
  const day = typeof eventDate === "string" ? eventDate.trim() : "";
  if (day && !validDay(day))
    return { ok: false, error: "Use a real date in YYYY-MM-DD form." };
  if (day && fact?.category !== "event")
    return { ok: false, error: "Event dates apply only to event facts." };
  const project = factProject(fact?.scope);
  return {
    ok: true,
    body: {
      id: fact?.id,
      text: value,
      confirm: true,
      ...(project ? { project } : {}),
      ...(day ? { eventDate: day } : {}),
    },
  };
}

export function queueTotals(rows) {
  const totals = { pending: 0, running: 0, failed: 0, done: 0 };
  if (!Array.isArray(rows)) return totals;
  for (const row of rows) {
    if (!row || typeof row !== "object" || !Number.isFinite(row.count))
      continue;
    if (row.status in totals) totals[row.status] += row.count;
  }
  return totals;
}

export function errorText(code) {
  switch (code) {
    case "not-provisioned":
      return "The extension proxy has no admin token. See the extension README.";
    case "admin-token-rejected":
      return "The memory worker rejected the admin token.";
    case "worker-unavailable":
      return "The memory worker is not reachable on 127.0.0.1:4771.";
    case "confirmation-required":
      return "This action needs explicit confirmation.";
    case "not-found":
      return "That memory was not found.";
    case "invalid-request":
      return "The request was rejected as invalid.";
    case "stale":
      return "This memory changed since you opened it. Reload before correcting.";
    case "dreaming-disabled":
      return "Dreaming is disabled in the worker (no dream model configured).";
    case "unauthorized":
      return "The extension service rejected the host token.";
    case "NO_SERVICE":
      return "The extension service is not running. Reopen the panel.";
    case "DISABLED":
      return "The extension is paused in Settings → Extensions.";
    case "NOT_GRANTED":
      return "The host has not approved the extension's capabilities.";
    case "HOST_TIMEOUT":
      return "The host did not answer in time.";
    case "HOST_UNAVAILABLE":
      return "This panel is not running inside OpenChamber.";
    default:
      return "The request failed. Check the extension and worker logs.";
  }
}

export function timeLabel(value, locale) {
  if (typeof value !== "string") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return value;
  }
}

export function shortScope(scope) {
  const project = factProject(scope);
  return project ? "project" : "personal";
}
