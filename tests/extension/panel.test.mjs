import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  correctionRequest,
  errorText,
  factProject,
  normalizeMode,
  queueTotals,
  searchRequest,
  shortScope,
  validDay,
} from "../../extension/panel/src/logic.js";
import { extension } from "./helpers.mjs";

describe("panel logic", () => {
  it("maps project scope back to a project id", () => {
    expect(factProject("project:proj-1")).toBe("proj-1");
    expect(factProject("personal")).toBeUndefined();
    expect(factProject("project:")).toBeUndefined();
    expect(shortScope("project:proj-1")).toBe("project");
    expect(shortScope("personal")).toBe("personal");
  });

  it("validates correction input and dates", () => {
    const fact = {
      id: "f1",
      scope: "project:oc_demo",
      category: "preference",
    };
    expect(correctionRequest(fact, "  new text  ", "")).toEqual({
      ok: true,
      body: {
        id: "f1",
        text: "new text",
        confirm: true,
        project: "oc_demo",
      },
    });
    expect(
      correctionRequest(
        { ...fact, scope: "personal", category: "event" },
        "new text",
        "2026-11-02",
      ),
    ).toEqual({
      ok: true,
      body: {
        id: "f1",
        text: "new text",
        confirm: true,
        eventDate: "2026-11-02",
      },
    });
    expect(correctionRequest(fact, "   ", "").ok).toBe(false);
    expect(correctionRequest(fact, "tiny", "").ok).toBe(false);
    expect(correctionRequest(fact, "new text", "2026-02-30").ok).toBe(false);
    expect(correctionRequest(fact, "new text", "2026-11-02").ok).toBe(false);
    expect(validDay("2026-02-28")).toBe(true);
    expect(validDay("2026-2-28")).toBe(false);
  });

  it("validates search input client-side", () => {
    expect(searchRequest("  tea  ", "history")).toEqual({
      ok: true,
      body: { text: "tea", mode: "history", limit: 10 },
    });
    expect(searchRequest("   ", "current").ok).toBe(false);
    expect(searchRequest("x".repeat(2_001), "current").ok).toBe(false);
    expect(normalizeMode("bogus")).toBe("current");
  });

  it("totals queue rows by status", () => {
    expect(
      queueTotals([
        { status: "pending", count: 2 },
        { status: "pending", count: 1 },
        { status: "failed", count: 4 },
        { status: "other", count: 9 },
        null,
      ]),
    ).toEqual({ pending: 3, running: 0, failed: 4, done: 0 });
  });

  it("has a message for every proxy and host error code", () => {
    for (const code of [
      "not-provisioned",
      "admin-token-rejected",
      "worker-unavailable",
      "confirmation-required",
      "stale",
      "dreaming-disabled",
      "NO_SERVICE",
      "HOST_UNAVAILABLE",
    ]) {
      expect(errorText(code)).not.toMatch(/failed\. Check the extension/);
    }
  });
});

describe("panel artifact", () => {
  const path = join(extension, "panel/main.js");

  it("is a committed classic script, not an ES module", () => {
    const code = readFileSync(path, "utf8");
    expect(statSync(path).size).toBeGreaterThan(10_000);
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/^\s*export\s/m);
    expect(() => new Function(code)).not.toThrow();
    expect(code).toContain("serviceRequest");
  });

  it("ships the strings the panel renders", () => {
    const code = readFileSync(path, "utf8");
    for (const text of [
      "Memory",
      "Profile",
      "Search",
      "Queue",
      "Forget permanently",
      "Opt out of this session",
      "Correct…",
      "Save correction",
      "Run dream now",
      "Personal scope only",
    ]) {
      expect(code).toContain(text);
    }
  });
});
