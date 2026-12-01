import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const repo = resolve(
  dirname(new URL(import.meta.url).pathname),
  "../..",
);
export const extension = join(repo, "extension");

function candidate(path) {
  return existsSync(join(path, "package.json")) ? path : null;
}

export function resolveSdk() {
  if (process.env.OPENCHAMBER_SDK) {
    const found = candidate(process.env.OPENCHAMBER_SDK.trim());
    if (found) return found;
  }
  const pinned = candidate(join(repo, "node_modules", "@openchamber", "sdk"));
  if (pinned) return pinned;
  const nvm = join(homedir(), ".nvm/versions/node");
  if (existsSync(nvm)) {
    for (const version of readdirSync(nvm).sort().reverse()) {
      const found = candidate(
        join(
          nvm,
          version,
          "lib/node_modules/@openchamber/web/node_modules/@openchamber/sdk",
        ),
      );
      if (found) return found;
    }
  }
  return candidate(
    "/usr/local/lib/node_modules/@openchamber/web/node_modules/@openchamber/sdk",
  );
}

export async function sdkSchemas() {
  const sdk = resolveSdk();
  if (!sdk) return null;
  return import(pathToFileURL(join(sdk, "dist/schemas.js")).href);
}

export async function sdkIndex() {
  const sdk = resolveSdk();
  if (!sdk) return null;
  return import(pathToFileURL(join(sdk, "dist/index.js")).href);
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
