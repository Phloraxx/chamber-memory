import { existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { describe, expect, it } from "vitest";
import { extension, readJson, sdkIndex, sdkSchemas } from "./helpers.mjs";

const manifestPath = join(extension, "package.json");
const pkg = readJson(manifestPath);
const block = pkg.openchamber;
const contributes = block.contributes;

describe("OpenChamber manifest", () => {
  it("parses on the installed 2.8.0 SDK", async () => {
    const schemas = await sdkSchemas();
    if (!schemas) {
      // The host SDK is not installed; the rest of this file still checks the contract by hand.
      expect(block.apiVersion).toBe(1);
      return;
    }
    const result = schemas.parseManifestJson(
      readFileSync(manifestPath, "utf8"),
    );
    expect(
      result.ok,
      result.ok ? "" : `${result.code}: ${result.message}`,
    ).toBe(true);
    expect(result.manifest.apiVersion).toBe(1);
    expect(result.manifest.contributes.panel.id).toBe("chamber-memory");
    expect(result.manifest.contributes.panel.name).toBe("Memory");
    expect(result.manifest.contributes.panel.mobile).toBe(true);
    expect(result.manifest.contributes.service).toEqual({
      entry: "service/main.js",
      runtime: "host",
      provides: ["opencode"],
    });
    expect(result.manifest.contributes.statusSection.source).toEqual({
      path: "/status",
      interval: 5000,
    });
    expect(result.manifest.contributes.capabilities).toBeUndefined();
  });

  it("requests only the service and OpenCode read grants", async () => {
    const sdk = await sdkIndex();
    if (!sdk) return;
    const result = (await sdkSchemas()).parseManifestJson(
      readFileSync(manifestPath, "utf8"),
    );
    expect(result.ok).toBe(true);
    expect(
      new Set(sdk.requestedGuestCapabilities(result.manifest.contributes)),
    ).toEqual(new Set(["service", "opencode"]));
  });

  it("declares every file the host install check requires", () => {
    const entries = [contributes.panel.entry, contributes.service.entry];
    for (const entry of entries) {
      expect(typeof entry).toBe("string");
      const full = normalize(join(extension, entry));
      expect(full.startsWith(extension)).toBe(true);
      expect(existsSync(full), entry).toBe(true);
    }
    expect(existsSync(join(extension, block.icon)), block.icon).toBe(true);

    const html = readFileSync(join(extension, contributes.panel.entry), "utf8");
    const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(scripts.length).toBeGreaterThan(0);
    for (const source of scripts) {
      expect(source.startsWith("/") || source.startsWith("http")).toBe(false);
      expect(
        existsSync(join(extension, "panel", source.replace(/^\.\//, ""))),
        source,
      ).toBe(true);
    }
  });

  it("does not opt into an always-on service", () => {
    // The worker is supervised separately; the extension service is a private,
    // on-demand proxy and must not claim keepRunning or a schedule.
    expect(contributes.service.keepRunning).toBeUndefined();
    expect(contributes.service.schedule).toBeUndefined();
    // The only read role is used to resolve the real OpenCode project id for the
    // open session; OpenChamber's own project ids are a different namespace.
    expect(contributes.service.provides).toEqual(["opencode"]);
    expect(contributes.sessionEvents).toBeUndefined();
    expect(contributes.opencodePlugin).toBeUndefined();
    expect(contributes.integration).toBeUndefined();
  });

  it("keeps secrets out of the package", () => {
    const text = readFileSync(manifestPath, "utf8");
    expect(text).not.toMatch(/[A-Za-z0-9_-]{40,}/);
    expect(text).not.toMatch(/"token"/);
  });
});
