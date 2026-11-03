import type { MemoryRegistryDeps } from "./memoryRegistry.js";

/** In-memory file backing so the registry never touches disk and stays isolated per test. */
export function inMemoryDeps(now: () => Date): {
  deps: MemoryRegistryDeps;
  files: Map<string, string>;
} {
  const files = new Map<string, string>();
  const deps: MemoryRegistryDeps = {
    async readFile(path) {
      const content = files.get(path);
      if (content === undefined) throw new Error("ENOENT");
      return content;
    },
    async writeFile(path, data) {
      files.set(path, data);
    },
    async mkdir() {
      return undefined;
    },
    async fileExists(path) {
      return files.has(path);
    },
    now,
  };
  return { deps, files };
}
