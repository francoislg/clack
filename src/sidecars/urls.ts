import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getSecureDirSync } from "../secureDir.js";
import { registerSecret } from "../secretRedaction.js";
import { getSidecarsPath, loadSidecars } from "./config.js";
import { sidecarPlaceholderName, sidecarTokenAlias } from "./names.js";
import type { SidecarsFile } from "./schema.js";

export interface SidecarUrlDeps {
  loadSidecars: () => SidecarsFile;
  readToken: (name: string) => string | undefined;
  env: NodeJS.ProcessEnv;
  registerSecret: (value: string) => void;
}

export const SIDECAR_PLACEHOLDER_PREFIX = "CLACK_SIDECAR_URL_";

function readSidecarToken(name: string): string | undefined {
  const path = join(getSecureDirSync(), "sidecar-tokens", name);
  if (!existsSync(path)) return undefined;
  return readFileSync(path, "utf8").trim();
}

function defaultSidecarUrlDeps(): SidecarUrlDeps {
  return {
    loadSidecars: () => loadSidecars(getSidecarsPath()),
    readToken: readSidecarToken,
    env: process.env,
    registerSecret,
  };
}

/** The URL a `${CLACK_SIDECAR_URL_<NAME>}` placeholder resolves to, or undefined when `placeholder` isn't one. */
export function resolveSidecarPlaceholder(
  placeholder: string,
  deps: SidecarUrlDeps = defaultSidecarUrlDeps(),
): string | undefined {
  if (!placeholder.startsWith(SIDECAR_PLACEHOLDER_PREFIX)) return undefined;
  const match = Object.entries(deps.loadSidecars()).find(
    ([name]) => sidecarPlaceholderName(name) === placeholder,
  );
  if (match === undefined) {
    throw new Error(`${placeholder} names no sidecar in data/sidecars.json`);
  }
  const [name, entry] = match;
  if (deps.env.CLACK_SIDECAR_NETWORK === "container") {
    const token = deps.readToken(name);
    if (token === undefined) {
      throw new Error(
        `${placeholder}: sidecar ${name} has no access token yet; deploy to create it`,
      );
    }
    deps.registerSecret(token);
    return `http://${sidecarTokenAlias(name, token)}:${entry.port}`;
  }
  return `http://127.0.0.1:${entry.port}`;
}
