import { dirname, sep } from "node:path";
import { vi } from "vitest";
import type { SecureDirFs } from "./secureDir.js";

export function enoent(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
}

export interface FsTable {
  files: Map<string, string>;
  dirs: Set<string>;
  links: Map<string, string>;
}

export function createFsMocks() {
  return {
    mkdir: vi.fn<SecureDirFs["mkdir"]>(),
    realpath: vi.fn<SecureDirFs["realpath"]>(),
    readdir: vi.fn<SecureDirFs["readdir"]>(),
    lstat: vi.fn<SecureDirFs["lstat"]>(),
    readFile: vi.fn<SecureDirFs["readFile"]>(),
    writeFile: vi.fn<SecureDirFs["writeFile"]>(),
    unlink: vi.fn<SecureDirFs["unlink"]>(),
  };
}

export type FsMocks = ReturnType<typeof createFsMocks>;

/** Programs each fs mock to answer from a path table keyed by platform-native paths. */
export function programFs(fs: FsMocks, table: FsTable): void {
  const isDir = (p: string) => table.dirs.has(p) || dirname(p) === p;
  fs.mkdir.mockImplementation(async (p) => {
    table.dirs.add(p);
    return undefined;
  });
  fs.realpath.mockImplementation(async (p) => {
    for (const [link, target] of table.links) {
      if (p === link || p.startsWith(`${link}${sep}`)) return target + p.slice(link.length);
    }
    if (isDir(p) || table.files.has(p)) return p;
    throw enoent(p);
  });
  fs.readdir.mockImplementation(async (p) => {
    if (!isDir(p)) throw enoent(p);
    const names = new Set<string>();
    for (const entry of [...table.files.keys(), ...table.dirs, ...table.links.keys()]) {
      if (entry.startsWith(`${p}${sep}`)) names.add(entry.slice(p.length + 1).split(sep)[0]);
    }
    return [...names];
  });
  const stat = (kind: "file" | "dir" | "link") => ({
    isFile: () => kind === "file",
    isDirectory: () => kind === "dir",
    isSymbolicLink: () => kind === "link",
  });
  fs.lstat.mockImplementation(async (p) => {
    if (table.links.has(p)) return stat("link");
    if (table.files.has(p)) return stat("file");
    if (isDir(p)) return stat("dir");
    throw enoent(p);
  });
  fs.readFile.mockImplementation(async (p) => {
    const content = table.files.get(p);
    if (content === undefined) throw enoent(p);
    return Buffer.from(content);
  });
  fs.writeFile.mockImplementation(async (p, data) => {
    table.files.set(p, data.toString());
  });
  fs.unlink.mockImplementation(async (p) => {
    if (!table.files.delete(p)) throw enoent(p);
  });
}
