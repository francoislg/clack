import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ClackPlugin } from "../plugins-sdk/sdk.js";

/** File URL of a local plugin entry, versioned by the first 16 hex chars of its content's sha256. */
export function localPluginModuleUrl(absPath: string, content: string | Buffer): string {
  const version = createHash("sha256").update(content).digest("hex").slice(0, 16);
  return `${pathToFileURL(absPath).href}?v=${version}`;
}

/**
 * The file a local plugin entry names: the path itself when it has an extension,
 * otherwise the folder's `index.js`. The loader and the entry watcher both use it,
 * so the watched file is the loaded one.
 */
export function localPluginEntryFile(absPath: string): string {
  return extname(absPath) === "" ? join(absPath, "index.js") : absPath;
}

/**
 * Import a local plugin entry (see {@link localPluginEntryFile}) through a URL
 * versioned by the entry file's content: an unchanged entry reuses the loaded
 * module and a changed one loads fresh. Files the entry imports are not
 * re-versioned. Returns the plugin function exported as `plugin` or as the
 * default export, or undefined.
 */
export async function importLocalPlugin(absPath: string): Promise<ClackPlugin | undefined> {
  const file = localPluginEntryFile(absPath);
  const content = await readFile(file);
  // The entry path is only known at runtime, so it cannot be a static import.
  const mod: unknown = await import(localPluginModuleUrl(file, content));
  if (typeof mod !== "object" || mod === null) return undefined;
  const named: unknown = Reflect.get(mod, "plugin");
  if (isClackPlugin(named)) return named;
  const fallback: unknown = Reflect.get(mod, "default");
  if (isClackPlugin(fallback)) return fallback;
  return undefined;
}

function isClackPlugin(value: unknown): value is ClackPlugin {
  return typeof value === "function";
}
