import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { getDataDir } from "../config.js";
import { sidecarsFileZod, type SidecarsFile } from "./schema.js";

export interface SidecarsLoaderDeps {
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
}

export const defaultSidecarsLoaderDeps: SidecarsLoaderDeps = {
  readFile: (p) => readFileSync(p, "utf8"),
  exists: existsSync,
};

export function getSidecarsPath(): string {
  return resolve(getDataDir(), "sidecars.json");
}

export function loadSidecars(
  path: string,
  deps: SidecarsLoaderDeps = defaultSidecarsLoaderDeps,
): SidecarsFile {
  if (!deps.exists(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(deps.readFile(path));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${path} is not valid JSON: ${message}`);
  }
  const result = sidecarsFileZod.safeParse(raw);
  if (!result.success) {
    throw new Error(`${path} is invalid:\n` + z.prettifyError(result.error));
  }
  return result.data;
}
