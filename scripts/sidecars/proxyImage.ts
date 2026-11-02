import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface ProxyImageDeps {
  /** Repo-relative paths of every file under `dir`, recursively. */
  listFiles: (dir: string) => string[];
  readFile: (path: string) => string;
}

export function listFilesRecursive(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

export const defaultProxyImageDeps: ProxyImageDeps = {
  listFiles: listFilesRecursive,
  readFile: (path) => readFileSync(path, "utf8"),
};

/** sha256 over `\n== <path> ==\n<content>` for each path, in sorted path order. */
export function filesHash(paths: string[], readFile: (path: string) => string): string {
  const hash = createHash("sha256");
  for (const path of [...paths].sort()) {
    hash.update(`\n== ${path} ==\n${readFile(path)}`);
  }
  return hash.digest("hex");
}

/** Content hash of everything the sidecar-proxy image is built from. */
export function proxyImageHash(deps: ProxyImageDeps): string {
  const proxyFiles = deps.listFiles("src/sidecarProxy").filter((p) => !p.endsWith(".test.ts"));
  return filesHash([...proxyFiles, "src/sidecars/schema.ts", "Dockerfile"], deps.readFile);
}

export function proxyImageTag(hash: string): string {
  return `sidecar-proxy-${hash.slice(0, 16)}`;
}
