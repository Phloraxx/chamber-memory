import { connectHost } from "@openchamber/sdk";
import { applyHostReady } from "@openchamber/sdk/ui";
import {
  correctionRequest,
  errorText,
  factProject,
  MODES,
  normalizeMode,
  queueTotals,
  searchRequest,
  shortScope,
  timeLabel,
} from "./logic.js";

const host = connectHost();
const root = document.querySelector("#root");

const state = {
  ready: null,
  mounted: false,
  booted: false,
  tab: "profile",
  directory: null,
  session: null,
  projectId: undefined,
  projectReason: undefined,
  projectResolvedFor: null,
  profile: null,
  results: null,
  lastSearch: { text: "", mode: "current" },
  detail: null,
  jobRows: null,
  providerRetryAt: null,
  health: null,
  dreams: null,
  dreamsReason: undefined,
  notice: null,
  busy: false,
  forgetArmed: false,
  correctArmed: false,
  optOutArmed: false,
};

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "disabled") node.disabled = Boolean(value);
    else node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

function failure(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

async function api(method, path, body) {
  let result;
  try {
    result = await host.serviceRequest({
      method,
      path,
      ...(body === undefined ? {} : { body }),
    });
  } catch (error) {
    throw failure(error?.code ?? "HOST_UNAVAILABLE");
  }
  let payload = result?.body;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      payload = undefined;
    }
  }
  if (result?.status >= 200 && result.status < 300) return payload;
  throw failure(payload?.error ?? "request-failed");
}

function say(tone, text) {
  state.notice = text ? { tone, text } : null;
}

async function run(action, busyText) {
  if (state.busy) return;
  state.busy = true;
  if (busyText) say("info", busyText);
  updateHeader();
  try {
    await action();
  } catch (error) {
    say("error", errorText(error?.code ?? error?.message));
  } finally {
    state.busy = false;
    updateHeader();
    renderView();
  }
}

function updateHeader() {
  const status = root.querySelector("#sync");
  if (!status) return;
  status.textContent = state.busy
    ? "Working…"
    : state.projectId
      ? "Project scope"
      : "Personal scope only";
  status.title = state.projectId
    ? state.projectId
    : state.projectReason === "opencode-unavailable"
      ? "The OpenCode read grant is unavailable, so project-scoped memories are not searched."
      : state.projectReason === "no-project"
        ? "This session has no OpenCode project id."
        : "No session is open, so only personal memories are searched.";
}

function mountShell() {
  root.replaceChildren();
  const tabs = el("nav", { class: "tabs", role: "tablist" });
  for (const tab of [
    { id: "profile", label: "Profile" },
    { id: "search", label: "Search" },
    { id: "queue", label: "Queue" },
  ]) {
    tabs.append(
      el("button", {
        class: "tab",
        type: "button",
        role: "tab",
        "aria-selected": String(state.tab === tab.id),
        text: tab.label,
        onClick: () => selectTab(tab.id),
      }),
    );
  }
  root.append(
    el("header", { class: "bar" }, [
      el("div", { class: "titles" }, [
        el("h1", { text: "Memory" }),
        el("div", { id: "sync", class: "sync", text: "Personal scope" }),
      ]),
      el("button", {
        class: "icon-button",
        type: "button",
        "aria-label": "Refresh",
        title: "Refresh",
        text: "↻",
        onClick: () => refresh(),
      }),
    ]),
    tabs,
    el("div", {
      id: "notice",
      class: "notice",
      role: "status",
      "aria-live": "polite",
    }),
    el("main", { id: "view", class: "view" }),
    el("footer", { class: "foot", text: "Worker 127.0.0.1:4771" }),
  );
  updateHeader();
}

function selectTab(tab) {
  if (state.tab === tab) return;
  state.tab = tab;
  state.forgetArmed = false;
  state.optOutArmed = false;
  for (const button of root.querySelectorAll(".tab")) {
    button.setAttribute(
      "aria-selected",
      String(button.textContent?.toLowerCase() === tab),
    );
  }
  renderView();
  if (tab === "profile" && state.profile === null) void loadProfile();
  if (tab === "queue") void loadQueue();
}

function renderNotice() {
  const box = root.querySelector("#notice");
  if (!box) return;
  box.replaceChildren();
  if (!state.notice) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.className = `notice ${state.notice.tone}`;
  box.textContent = state.notice.text;
}

function renderView() {
  if (!state.mounted) return;
  const view = root.querySelector("#view");
  if (!view) return;
  for (const button of root.querySelectorAll(".tab")) {
    button.setAttribute(
      "aria-selected",
      String(button.textContent?.toLowerCase() === state.tab),
    );
  }
  renderNotice();
  view.replaceChildren();
  if (state.tab === "profile")
    view.append(state.detail ? detailView() : profileView());
  else if (state.tab === "search") view.append(searchView());
  else view.append(queueView());
}

function loading(text = "Loading…") {
  return el("div", { class: "empty", text });
}

function empty(title, body) {
  return el("div", { class: "empty" }, [
    el("strong", { text: title }),
    body ? el("div", { text: body }) : null,
  ]);
}

function chip(text, tone) {
  return el("span", { class: `chip ${tone ?? ""}`, text });
}

function evidenceLine(evidence) {
  if (!Array.isArray(evidence) || evidence.length === 0)
    return "No evidence recorded";
  const first = evidence[0];
  const where = first.session
    ? `session ${String(first.session).slice(0, 18)}`
    : "a conversation";
  const more = evidence.length > 1 ? ` · +${evidence.length - 1} more` : "";
  return `Quoted from ${where}${more}`;
}

function factRow(fact, onOpen) {
  return el("button", { class: "row", type: "button", onClick: onOpen }, [
    el("span", { class: "row-top" }, [
      chip(fact.category ?? "fact"),
      chip(shortScope(fact.scope), "ghost"),
      el("span", {
        class: "when",
        text: timeLabel(fact.validFrom, state.ready?.locale),
      }),
    ]),
    el("span", { class: "row-text", text: fact.text ?? "" }),
    el("span", { class: "row-meta", text: evidenceLine(fact.evidence) }),
  ]);
}

function profileView() {
  if (state.profile === null) return loading();
  if (state.profile.length === 0) {
    return empty(
      "No standing facts yet",
      "Personal facts appear here after the worker learns from completed conversations.",
    );
  }
  const list = el("div", { class: "list" });
  for (const fact of state.profile) {
    list.append(
      factRow(fact, () => openDetail(fact.id, factProject(fact.scope))),
    );
  }
  return list;
}

function searchView() {
  const input = el("input", {
    class: "input",
    type: "search",
    placeholder: "Search memories (current, history, upcoming)",
    value: state.lastSearch.text,
    "aria-label": "Search memories",
    onKeydown: (event) => {
      if (event.key === "Enter") submitSearch(input.value, select.value);
    },
  });
  const select = el("select", {
    class: "input select",
    "aria-label": "Search mode",
  });
  for (const mode of MODES) {
    select.append(
      el("option", {
        value: mode.id,
        text: mode.label,
        selected: state.lastSearch.mode === mode.id,
      }),
    );
  }
  const form = el(
    "form",
    {
      class: "search",
      onSubmit: (event) => {
        event.preventDefault();
        submitSearch(input.value, select.value);
      },
    },
    [
      input,
      select,
      el("button", { class: "button", type: "submit", text: "Search" }),
    ],
  );

  const body = el("div", { class: "list" });
  if (!state.projectId) {
    body.append(
      el("div", {
        class: "scope-note",
        text:
          state.projectReason === "opencode-unavailable"
            ? "Personal scope only: OpenChamber has not granted the OpenCode read role, so the real project id cannot be resolved."
            : "Personal scope only: no OpenCode project id is available for this session.",
      }),
    );
  }
  if (state.results === null)
    body.append(
      empty(
        "Search your memory",
        "Matches show their quoted evidence; open one to see history.",
      ),
    );
  else if (state.results.length === 0)
    body.append(
      empty("No matches", "Try a shorter query or the history mode."),
    );
  else {
    for (const fact of state.results) {
      body.append(
        factRow(fact, () => openDetail(fact.id, factProject(fact.scope))),
      );
    }
  }
  return el("div", {}, [form, body]);
}

function metaRow(label, value) {
  return el("div", { class: "meta-row" }, [
    el("span", { class: "meta-label", text: label }),
    el("span", { class: "meta-value", text: value || "—" }),
  ]);
}

function detailView() {
  const { fact, history } = state.detail;
  const project = factProject(fact.scope);
  const back = el("button", {
    class: "link",
    type: "button",
    text: "← Back",
    onClick: () => {
      state.detail = null;
      state.forgetArmed = false;
      state.correctArmed = false;
      renderView();
    },
  });
  const evidence =
    Array.isArray(fact.evidence) && fact.evidence.length > 0
      ? fact.evidence.map((source) =>
          el("div", { class: "evidence" }, [
            el("blockquote", { text: source.quote ?? "" }),
            el("div", {
              class: "when",
              text: [
                timeLabel(source.time, state.ready?.locale),
                source.session
                  ? `session ${String(source.session).slice(0, 18)}`
                  : "",
                source.message
                  ? `message ${String(source.message).slice(0, 18)}`
                  : "",
              ]
                .filter(Boolean)
                .join(" · "),
            }),
          ]),
        )
      : [
          el("div", {
            class: "empty",
            text: "No evidence was recorded for this fact.",
          }),
        ];

  const versions =
    Array.isArray(history) && history.length > 1
      ? el("section", { class: "section" }, [
          el("h2", { text: "History" }),
          ...history.map((version) =>
            el("div", { class: "version" }, [
              el("div", { class: "row-top" }, [
                chip(
                  version.validUntil ? "past" : "current",
                  version.validUntil ? "ghost" : "ok",
                ),
                el("span", {
                  class: "when",
                  text: `${timeLabel(version.validFrom, state.ready?.locale)}${version.validUntil ? ` → ${timeLabel(version.validUntil, state.ready?.locale)}` : ""}`,
                }),
              ]),
              el("div", { class: "row-text", text: version.text ?? "" }),
            ]),
          ),
        ])
      : null;

  let correction;
  if (!state.correctArmed) {
    correction = el("button", {
      class: "button",
      type: "button",
      text: "Correct…",
      onClick: () => {
        state.correctArmed = true;
        state.forgetArmed = false;
        renderView();
      },
    });
  } else {
    const text = el("textarea", {
      class: "input textarea",
      rows: "4",
      "aria-label": "Corrected fact text",
      value: fact.text ?? "",
    });
    const date = el("input", {
      class: "input",
      type: "date",
      value: fact.eventDate ?? "",
      "aria-label": "Event date (optional)",
    });
    const proof = el("input", {
      class: "input",
      type: "text",
      placeholder: "type CORRECT",
      "aria-label": "Type CORRECT to confirm",
      onInput: (event) => {
        confirm.disabled = event.target.value !== "CORRECT";
      },
    });
    const confirm = el("button", {
      class: "button",
      type: "button",
      text: "Save correction",
      disabled: true,
      onClick: () =>
        void run(async () => {
          const request = correctionRequest(fact, text.value, date.value);
          if (!request.ok) {
            say("error", request.error);
            return;
          }
          await api("POST", "/api/correct", request.body);
          state.correctArmed = false;
          state.profile = null;
          state.results = null;
          const payload = await api(
            "GET",
            `/api/facts/${encodeURIComponent(fact.id)}${project ? `?project=${encodeURIComponent(project)}` : ""}`,
          );
          if (payload?.fact) {
            state.detail = {
              fact: payload.fact,
              history: Array.isArray(payload.history) ? payload.history : [],
            };
          }
          await host.toast({ kind: "success", message: "Memory corrected." });
        }, "Saving correction…"),
    });
    correction = el("div", { class: "confirm" }, [
      el("div", {
        class: "confirm-text",
        text: "Saves a new version and keeps the prior version and its evidence. Type CORRECT to confirm.",
      }),
      el("label", { class: "field" }, [
        el("span", { class: "field-label", text: "Fact" }),
        text,
      ]),
      el("label", { class: "field" }, [
        el("span", { class: "field-label", text: "Event date (optional)" }),
        date,
      ]),
      proof,
      el("div", { class: "confirm-actions" }, [
        el("button", {
          class: "button ghost",
          type: "button",
          text: "Cancel",
          onClick: () => {
            state.correctArmed = false;
            renderView();
          },
        }),
        confirm,
      ]),
    ]);
  }

  let forget;
  if (!state.forgetArmed) {
    forget = el("button", {
      class: "button danger",
      type: "button",
      text: "Forget…",
      onClick: () => {
        state.forgetArmed = true;
        renderView();
      },
    });
  } else {
    const input = el("input", {
      class: "input",
      type: "text",
      placeholder: "type FORGET",
      "aria-label": "Type FORGET to confirm",
      onInput: (event) => {
        confirm.disabled = event.target.value !== "FORGET";
      },
    });
    const confirm = el("button", {
      class: "button danger",
      type: "button",
      text: "Forget permanently",
      disabled: true,
      onClick: () =>
        void run(async () => {
          await api("POST", "/api/forget", {
            id: fact.id,
            confirm: true,
            ...(project ? { project } : {}),
          });
          state.detail = null;
          state.forgetArmed = false;
          state.profile = null;
          state.results = null;
          await host.toast({ kind: "success", message: "Memory forgotten." });
          await loadProfile();
        }, "Forgetting…"),
    });
    forget = el("div", { class: "confirm" }, [
      el("div", {
        class: "confirm-text",
        text: "This deletes the fact, its history and its evidence. Type FORGET to confirm.",
      }),
      input,
      el("div", { class: "confirm-actions" }, [
        el("button", {
          class: "button ghost",
          type: "button",
          text: "Cancel",
          onClick: () => {
            state.forgetArmed = false;
            renderView();
          },
        }),
        confirm,
      ]),
    ]);
  }

  return el("div", { class: "detail" }, [
    back,
    el("div", { class: "row-top" }, [
      chip(fact.category ?? "fact"),
      chip(shortScope(fact.scope), "ghost"),
      fact.standing ? chip("standing", "ok") : null,
    ]),
    el("p", { class: "detail-text", text: fact.text ?? "" }),
    el("div", { class: "meta" }, [
      metaRow("Scope", fact.scope),
      metaRow("Valid from", timeLabel(fact.validFrom, state.ready?.locale)),
      metaRow(
        "Valid until",
        fact.validUntil
          ? timeLabel(fact.validUntil, state.ready?.locale)
          : "still current",
      ),
      metaRow("Recorded", timeLabel(fact.recordedAt, state.ready?.locale)),
      metaRow("Key", fact.key),
    ]),
    el("section", { class: "section" }, [
      el("h2", { text: "Provenance" }),
      ...evidence,
    ]),
    versions,
    el("section", { class: "section" }, [
      el("h2", { text: "Correct" }),
      correction,
    ]),
    el("section", { class: "section" }, [el("h2", { text: "Forget" }), forget]),
  ]);
}

function queueView() {
  if (state.jobRows === null && state.health === null) return loading();
  const totals = queueTotals(state.jobRows);
  const health = state.health;
  const rows = [];
  rows.push(
    el("div", { class: "meta-row" }, [
      el("span", { class: "meta-label", text: "Worker" }),
      el("span", { class: "meta-value" }, [
        chip(
          health?.worker ?? "unknown",
          health?.worker === "up" ? "ok" : "bad",
        ),
      ]),
    ]),
  );
  rows.push(
    el("div", { class: "meta-row" }, [
      el("span", { class: "meta-label", text: "Admin token" }),
      el("span", {
        class: "meta-value",
        text: health?.provisioned
          ? "provisioned"
          : `not usable (${health?.reason ?? "unknown"})`,
      }),
    ]),
  );
  if (health?.provisioned === false) {
    rows.push(
      el("div", {
        class: "notice warning",
        text: 'Create ~/.config/chamber-memory/extension.json (0600) with {"token": "<admin token>"}. See the extension README.',
      }),
    );
  }
  if (state.providerRetryAt) {
    rows.push(
      el("div", {
        class: "notice warning",
        text: `Learning and dreaming are paused by the provider until ${timeLabel(state.providerRetryAt, state.ready?.locale)}. Recall is available.`,
      }),
    );
  }

  const table = el("table", { class: "jobs" }, [
    el("thead", {}, [
      el("tr", {}, [
        el("th", { text: "Kind" }),
        el("th", { text: "Status" }),
        el("th", { text: "Count" }),
        el("th", { text: "Error" }),
      ]),
    ]),
    el(
      "tbody",
      {},
      (state.jobRows ?? []).length === 0
        ? [
            el("tr", {}, [
              el("td", { colspan: "4", text: "No jobs recorded." }),
            ]),
          ]
        : (state.jobRows ?? []).map((row) =>
            el("tr", {}, [
              el("td", { text: row.kind ?? "" }),
              el("td", {}, [
                chip(
                  row.status ?? "",
                  row.status === "failed"
                    ? "bad"
                    : row.status === "pending"
                      ? "warn"
                      : "ok",
                ),
              ]),
              el("td", { class: "num", text: String(row.count ?? 0) }),
              el("td", { text: row.error ?? "" }),
            ]),
          ),
    ),
  ]);

  const sessionId = state.session?.id;
  const optOut = sessionId
    ? el("div", { class: "confirm" }, [
        el("div", {
          class: "confirm-text",
          text: "Opting out stops new turns in this session from being learned. Existing memories stay until you forget them.",
        }),
        state.optOutArmed
          ? el("button", {
              class: "button danger",
              type: "button",
              text: "Opt out of this session",
              onClick: () =>
                void run(async () => {
                  await api("POST", "/api/opt-out", { session: sessionId });
                  state.optOutArmed = false;
                  await host.toast({
                    kind: "success",
                    message: "Session opted out of learning.",
                  });
                }, "Opting out…"),
            })
          : el("button", {
              class: "button",
              type: "button",
              text: "Opt out of this session…",
              onClick: () => {
                state.optOutArmed = true;
                renderView();
              },
            }),
      ])
    : el("div", {
        class: "empty",
        text: "Open a chat to opt its session out.",
      });

  const dreams = state.dreams;
  const reviews = Array.isArray(dreams?.reviews) ? dreams.reviews : [];
  const dreaming = dreams
    ? el("div", { class: "section" }, [
        el("h2", { text: "Dreaming" }),
        el("div", { class: "meta" }, [
          metaRow(
            "Dreaming",
            dreams.enabled ? "enabled" : "disabled in the worker",
          ),
          metaRow("Recent reviews", String(reviews.length)),
        ]),
        dreams.enabled
          ? null
          : el("div", {
              class: "notice warning",
              text: "Dreaming is disabled: configure CHAMBER_MEMORY_DREAM_MODEL on the worker.",
            }),
        el("button", {
          class: "button",
          type: "button",
          text: "Run dream now",
          disabled: !dreams.enabled || state.busy,
          onClick: () => void runDream(),
        }),
        reviews.length === 0
          ? el("div", { class: "empty", text: "No review pairs recorded yet." })
          : el(
              "div",
              { class: "reviews" },
              reviews.slice(0, 8).map((review) =>
                el("div", { class: "review" }, [
                  el("div", { class: "row-top" }, [
                    chip(review.kind ?? "pair"),
                    el("span", {
                      class: "when",
                      text: timeLabel(review.recordedAt, state.ready?.locale),
                    }),
                  ]),
                  el("div", {
                    class: "row-meta",
                    text: `${String(review.first ?? "").slice(0, 8)} → ${String(review.second ?? "").slice(0, 8)}`,
                  }),
                ]),
              ),
            ),
        el("div", {
          class: "empty",
          text: "Reviews are fact pairs the dreamer flagged; correction and forgetting stay manual.",
        }),
      ])
    : el("div", {
        class: "empty",
        text:
          state.dreamsReason === "not-provisioned"
            ? "Dreaming status needs the admin token."
            : "Dreaming status is unavailable.",
      });

  return el("div", { class: "queue" }, [
    el("section", { class: "section" }, [
      el("h2", { text: "Learning queue" }),
      el("div", { class: "meta" }, rows),
    ]),
    el("section", { class: "section" }, [
      el("h2", { text: "Job groups" }),
      el("div", {
        class: "totals",
        text: `${totals.pending} pending · ${totals.running} running · ${totals.failed} failed · ${totals.done} done`,
      }),
      table,
    ]),
    dreaming,
    el("section", { class: "section" }, [
      el("h2", { text: "Session" }),
      optOut,
    ]),
  ]);
}

async function runDream() {
  await run(async () => {
    const payload = await api("POST", "/api/dreams");
    say(
      "info",
      payload?.queued
        ? "Dream queued."
        : "A dream for today is already queued.",
    );
    await loadQueue();
  }, "Queueing dream…");
}

async function loadProfile() {
  const payload = await api("GET", "/api/profile");
  state.profile = Array.isArray(payload?.profile) ? payload.profile : [];
}

async function loadQueue() {
  state.jobRows = null;
  state.providerRetryAt = null;
  state.health = null;
  state.dreams = null;
  state.dreamsReason = undefined;
  renderView();
  const dreamsPath = state.projectId
    ? `/api/dreams?project=${encodeURIComponent(state.projectId)}`
    : "/api/dreams";
  const [health, jobs, dreams] = await Promise.allSettled([
    api("GET", "/api/health"),
    api("GET", "/api/status"),
    api("GET", dreamsPath),
  ]);
  if (health.status === "fulfilled") state.health = health.value;
  else
    state.health = {
      worker: "unknown",
      provisioned: null,
      reason: health.reason?.code,
    };
  if (jobs.status === "fulfilled") {
    state.jobRows = Array.isArray(jobs.value?.jobs) ? jobs.value.jobs : [];
    const retryAt = jobs.value?.providerRetryAt;
    if (typeof retryAt === "string" && Number.isFinite(Date.parse(retryAt)))
      state.providerRetryAt = retryAt;
  } else state.jobRows = [];
  if (dreams.status === "fulfilled" && dreams.value) {
    state.dreams = {
      enabled: Boolean(dreams.value.enabled),
      reviews: Array.isArray(dreams.value.reviews) ? dreams.value.reviews : [],
    };
  } else {
    state.dreamsReason = dreams.reason?.code ?? "unavailable";
  }
  renderView();
}

async function submitSearch(text, mode) {
  const request = searchRequest(text, mode);
  if (!request.ok) {
    say("error", request.error);
    renderView();
    return;
  }
  await run(async () => {
    const body = state.projectId
      ? { ...request.body, project: state.projectId }
      : request.body;
    const payload = await api("POST", "/api/recall", body);
    state.results = Array.isArray(payload?.matches) ? payload.matches : [];
    state.lastSearch = { text: request.body.text, mode: normalizeMode(mode) };
    say(
      "info",
      `${state.results.length} match${state.results.length === 1 ? "" : "es"}`,
    );
  }, "Searching…");
}

async function openDetail(id, project) {
  await run(async () => {
    const payload = await api(
      "GET",
      `/api/facts/${encodeURIComponent(id)}${project ? `?project=${encodeURIComponent(project)}` : ""}`,
    );
    if (!payload?.fact) throw failure("not-found");
    state.detail = {
      fact: payload.fact,
      history: Array.isArray(payload.history) ? payload.history : [],
    };
    state.tab = "profile";
    state.forgetArmed = false;
    state.correctArmed = false;
  }, "Loading memory…");
}

async function resolveProject() {
  const session = state.session?.id ?? null;
  state.projectResolvedFor = session;
  state.projectId = undefined;
  state.projectReason = undefined;
  if (!session) {
    state.projectReason = "no-session";
    updateHeader();
    return;
  }
  try {
    const payload = await api(
      "GET",
      `/api/project?session=${encodeURIComponent(session)}`,
    );
    if (typeof payload?.project === "string" && payload.project) {
      state.projectId = payload.project;
    } else {
      state.projectReason = payload?.reason ?? "unavailable";
    }
  } catch (error) {
    state.projectReason =
      error?.code === "NO_SERVICE" || error?.code === "DISABLED"
        ? "service-unavailable"
        : "unavailable";
  }
  updateHeader();
}

async function boot() {
  await resolveProject();
  await run(async () => {
    await loadProfile();
  }, "Loading profile…");
}

async function refresh() {
  if (state.tab === "queue") {
    await run(loadQueue, "Loading queue…");
    return;
  }
  if (state.tab === "search" && state.lastSearch.text) {
    await submitSearch(state.lastSearch.text, state.lastSearch.mode);
    return;
  }
  await run(async () => {
    await loadProfile();
    state.results = null;
    state.detail = null;
    state.forgetArmed = false;
    state.correctArmed = false;
  }, "Refreshing…");
}

host.onReady((context) => {
  applyHostReady(context, document.documentElement);
  const changed = (context.session?.id ?? null) !== (state.session?.id ?? null);
  state.ready = context;
  state.directory = context.directory ?? null;
  state.session = context.session ?? null;
  if (!state.mounted) {
    state.mounted = true;
    mountShell();
    renderView();
  }
  updateHeader();
  if (!state.booted) {
    state.booted = true;
    void boot();
  } else if (changed) {
    void resolveProject().then(() => {
      state.dreams = null;
      renderView();
    });
  }
});

host.onDirectory((directory) => {
  state.directory = directory;
  updateHeader();
  renderView();
});

host.onSession((session) => {
  const changed = (session?.id ?? null) !== (state.session?.id ?? null);
  state.session = session;
  if (!changed) {
    renderView();
    return;
  }
  void resolveProject().then(() => {
    state.dreams = null;
    renderView();
  });
});

if (window.parent === window) {
  state.mounted = true;
  mountShell();
  say(
    "warning",
    "Open the Memory panel from OpenChamber's rail. Running it directly cannot reach the host.",
  );
  renderView();
}
