import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Operator-provisioned admin token for the memory worker.
 *
 * The token is never read from the environment, never written by this service,
 * never sent to the panel and never logged. The operator places it in a 0600
 * JSON file in their own config directory:
 *
 *   {"token": "<CHAMBER_MEMORY_ADMIN_TOKEN>"}
 *
 * The path is fixed; there is deliberately no URL or host setting here.
 */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,}$/;
export const MAX_CONFIG_BYTES = 1024;
export const REASONS = Object.freeze([
  "missing",
  "not-regular",
  "not-owner",
  "permissions",
  "too-large",
  "invalid-json",
  "invalid-shape",
  "invalid-token",
]);

export function configPath(env = process.env) {
  const base =
    env.XDG_CONFIG_HOME?.trim() ||
    join(env.HOME?.trim() || homedir(), ".config");
  return join(base, "chamber-memory", "extension.json");
}

/**
 * @returns {{ok: true, token: string} | {ok: false, reason: string}}
 */
export function loadAdminToken(path = configPath(), options = {}) {
  const uid = options.uid ?? process.getuid?.();
  let fd;
  try {
    // O_NOFOLLOW + fstat closes the lstat/read race and refuses symlinks.
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    return {
      ok: false,
      reason:
        error?.code === "ENOENT" || error?.code === "ENOTDIR"
          ? "missing"
          : "not-regular",
    };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { ok: false, reason: "not-regular" };
    if (uid !== undefined && stat.uid !== uid)
      return { ok: false, reason: "not-owner" };
    // 0600 or stricter. Group/world read, write or execute all fail closed.
    if (stat.mode & 0o077) return { ok: false, reason: "permissions" };
    if (stat.size > MAX_CONFIG_BYTES) return { ok: false, reason: "too-large" };

    let document;
    try {
      document = JSON.parse(readFileSync(fd, "utf8"));
    } catch {
      return { ok: false, reason: "invalid-json" };
    }
    if (!document || typeof document !== "object" || Array.isArray(document)) {
      return { ok: false, reason: "invalid-shape" };
    }
    const keys = Object.keys(document);
    if (keys.length !== 1 || keys[0] !== "token")
      return { ok: false, reason: "invalid-shape" };
    if (
      typeof document.token !== "string" ||
      !TOKEN_PATTERN.test(document.token)
    ) {
      return { ok: false, reason: "invalid-token" };
    }
    return { ok: true, token: document.token };
  } finally {
    closeSync(fd);
  }
}

const MESSAGES = {
  missing: "admin token file not found",
  "not-regular": "admin token path is not a regular file",
  "not-owner": "admin token file is not owned by this user",
  permissions: "admin token file must be mode 0600",
  "too-large": "admin token file is too large",
  "invalid-json": "admin token file is not valid JSON",
  "invalid-shape": 'admin token file must contain exactly {"token": "..."}',
  "invalid-token": "admin token has the wrong shape",
};

/** Operator-facing text. Never includes the token. */
export function describeReason(reason) {
  return MESSAGES[reason] ?? "admin token is not usable";
}
