import { readFileSync } from "node:fs";
import type { z } from "zod";
import { resolveInstructionFile } from "./instructions.js";

/**
 * Shared reading and validation for the per-repo service declaration files.
 */

/** File-system collaborators of the service declaration loaders. */
export interface ServiceConfigFileDeps {
  resolveInstructionFile: typeof resolveInstructionFile;
  readTextFile: (path: string) => string;
}

/** Production collaborators: the instruction cascade and a UTF-8 file read. */
export const defaultServiceConfigFileDeps: ServiceConfigFileDeps = {
  resolveInstructionFile,
  readTextFile: (path: string) => readFileSync(path, "utf-8"),
};

/** The parsed JSON of a declaration file, or why it could not be read or parsed. */
export type ReadJsonResult = { ok: true; json: unknown } | { ok: false; error: string };

/** Reads a declaration file and parses it as JSON, reporting read and parse failures. */
export function readJson(
  path: string,
  deps: Pick<ServiceConfigFileDeps, "readTextFile">,
): ReadJsonResult {
  let raw: string;
  try {
    raw = deps.readTextFile(path);
  } catch (err) {
    return { ok: false, error: `Failed to read ${path}: ${String(err)}` };
  }

  try {
    return { ok: true, json: JSON.parse(raw) };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${path}: ${String(err)}` };
  }
}

/** Adds an issue at `services.<index>.name` for every service reusing an earlier name. */
export function assertUniqueServiceNames(
  services: ReadonlyArray<{ name: string }>,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (const [index, service] of services.entries()) {
    if (seen.has(service.name)) {
      ctx.addIssue({
        code: "custom",
        path: ["services", index, "name"],
        message: `duplicate service name '${service.name}'`,
      });
    }
    seen.add(service.name);
  }
}
