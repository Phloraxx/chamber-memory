import {
  chmodSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { Fact, MemoryStore } from "../core/store.js";

const MEMORY_MAX_LINES = 200;

function ensurePrivateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = statSync(dir);
  if (!stat.isDirectory()) {
    throw new Error(`Markdown mirror path is not a directory: ${dir}`);
  }
  if (stat.mode & 0o077) chmodSync(dir, 0o700);
}

function writeAtomic(path: string, content: string) {
  const temp = `${path}.tmp-${process.pid}`;
  writeFileSync(temp, content, { encoding: "utf8", mode: 0o600 });
  renameSync(temp, path);
}

function slug(scope: string): string {
  const raw = scope.startsWith("project:") ? scope.slice(8) : scope;
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 80) || "default"
  );
}

function cleanLine(text: string): string {
  return text.replace(/[\r\n]+/gu, " ").trim();
}

function activeLine(fact: Omit<Fact, "owner">): string {
  const day = (fact.eventDate ?? fact.validFrom).slice(0, 10);
  const tag = fact.standing ? " · standing" : "";
  return `- \`${day}\` [${fact.category}${tag}] ${cleanLine(fact.text)} (\`${fact.key}\`)`;
}

function supersededLine(fact: Omit<Fact, "owner">): string {
  const from = fact.validFrom.slice(0, 10);
  const until = fact.validUntil?.slice(0, 10) ?? "unknown";
  return `- ~~${cleanLine(fact.text)}~~ (held \`${from}\` → \`${until}\`, \`${fact.key}\`)`;
}

function capLines(lines: string[], maxLines: number): string {
  if (lines.length <= maxLines) return `${lines.join("\n")}\n`;
  const omitted = lines.length - (maxLines - 1);
  return `${[
    ...lines.slice(0, maxLines - 1),
    `_... ${omitted} older lines omitted (query via memory_search or projects/*.md)._`,
  ].join("\n")}\n`;
}

/**
 * Exports active and historical facts into an orderly, human-readable Markdown tree:
 * - USER.md: standing and active personal preferences
 * - MEMORY.md: curated personal index + links to projects/*.md (capped at 200 lines)
 * - projects/<slug>.md: per-project active facts + struck-through superseded history
 */
export function syncMarkdownMirror(
  store: MemoryStore,
  owner: string,
  rootDir: string,
) {
  const root = resolve(rootDir);
  const projectsDir = join(root, "projects");
  ensurePrivateDir(root);
  ensurePrivateDir(projectsDir);

  const all = store.snapshot(owner);
  const personal = all.filter((fact) => fact.scope === "personal");
  const preferences = personal.filter(
    (fact) => fact.validUntil === null && fact.category === "preference",
  );
  const activePersonal = personal.filter(
    (fact) => fact.validUntil === null && fact.category !== "preference",
  );
  const supersededPersonal = personal.filter(
    (fact) => fact.validUntil !== null,
  );

  const userLines = [
    "# USER.md — Standing Preferences & Profile",
    "",
    "_Auto-exported from Chamber Memory SQLite store. Do not store secrets here._",
    "",
    ...(preferences.length
      ? preferences.map(activeLine)
      : ["_No standing personal preferences stored yet._"]),
  ];
  writeAtomic(join(root, "USER.md"), `${userLines.join("\n")}\n`);

  const byProject = new Map<string, Omit<Fact, "owner">[]>();
  for (const fact of all) {
    if (!fact.scope.startsWith("project:")) continue;
    const list = byProject.get(fact.scope) ?? [];
    list.push(fact);
    byProject.set(fact.scope, list);
  }

  const expectedProjectFiles = new Set<string>();
  const projectLinks: string[] = [];
  for (const [scope, list] of [...byProject.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const file = `${slug(scope)}.md`;
    expectedProjectFiles.add(file);
    const active = list.filter((fact) => fact.validUntil === null);
    const history = list.filter((fact) => fact.validUntil !== null);
    const name = scope.slice(8);
    projectLinks.push(
      `- [${name}](projects/${file}) — ${active.length} active, ${history.length} historical`,
    );
    const projectLines = [
      `# Project Memory: ${name}`,
      "",
      "## Active",
      "",
      ...(active.length ? active.map(activeLine) : ["_No active facts._"]),
      ...(history.length
        ? ["", "## Superseded / History", "", ...history.map(supersededLine)]
        : []),
    ];
    writeAtomic(join(projectsDir, file), `${projectLines.join("\n")}\n`);
  }

  for (const existing of readdirSync(projectsDir)) {
    if (existing.endsWith(".md") && !expectedProjectFiles.has(existing)) {
      unlinkSync(join(projectsDir, existing));
    }
  }

  const memoryLines = [
    "# MEMORY.md — Curated Personal & Project Index",
    "",
    "_Auto-exported from Chamber Memory. Capped at 200 lines; full details live in `USER.md`, `projects/*.md`, or SQLite._",
    "",
    "## Personal Facts & Events",
    "",
    ...(activePersonal.length
      ? activePersonal.map(activeLine)
      : ["_No active personal facts._"]),
    "",
    "## Projects",
    "",
    ...(projectLinks.length
      ? projectLinks
      : ["_No project memories recorded yet._"]),
    ...(supersededPersonal.length
      ? [
          "",
          "## Personal History (Superseded)",
          "",
          ...supersededPersonal.map(supersededLine),
        ]
      : []),
  ];
  writeAtomic(join(root, "MEMORY.md"), capLines(memoryLines, MEMORY_MAX_LINES));
}
