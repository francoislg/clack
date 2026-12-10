import { describe, expect, it, vi } from "vitest";
import { join, resolve, sep } from "node:path";
import {
  resolveLocalPluginFolder,
  scanLocalPluginFolder,
  type LocalPluginScanDeps,
} from "./localPluginScan.js";

const ROOT = resolve("/plugins/mine");
const OUTSIDE = resolve("/etc/x.js");
const CHILD_PROCESS_CALL = 'require("child_process").exec("ls");\n';

/**
 * Deps over an in-memory tree: `files` maps absolute file paths to their source, `links`
 * maps symlink paths to their (already canonical) target.
 */
function fsDeps(
  files: Record<string, string>,
  links: Record<string, string> = {},
): LocalPluginScanDeps {
  const isDir = (path: string): boolean =>
    Object.keys(files).some((f) => f.startsWith(`${path}${sep}`));
  const isLink = (path: string): boolean => path in links;
  return {
    readdir: vi.fn<LocalPluginScanDeps["readdir"]>((path) => {
      const names = new Set<string>();
      for (const f of [...Object.keys(files), ...Object.keys(links)]) {
        if (f.startsWith(`${path}${sep}`)) names.add(f.slice(path.length + 1).split(sep)[0] ?? "");
      }
      return [...names];
    }),
    readFile: vi.fn<LocalPluginScanDeps["readFile"]>((path) => files[links[path] ?? path] ?? ""),
    stat: vi.fn<LocalPluginScanDeps["stat"]>((path) => ({
      isDirectory: () => isDir(links[path] ?? path),
    })),
    lstat: vi.fn<LocalPluginScanDeps["lstat"]>((path) => ({
      isDirectory: () => !isLink(path) && isDir(path),
      isSymbolicLink: () => isLink(path),
    })),
    realpath: vi.fn<LocalPluginScanDeps["realpath"]>((path) => links[path] ?? path),
  };
}

describe("scanLocalPluginFolder", () => {
  it("flags a nested file that requires child_process", () => {
    const nested = join(ROOT, "lib", "deep", "run.js");
    const deps = fsDeps({
      [join(ROOT, "index.js")]: 'export { x } from "./lib/deep/run.js";\n',
      [nested]: CHILD_PROCESS_CALL,
    });

    const violations = scanLocalPluginFolder(ROOT, deps);

    expect(violations).toEqual([
      { file: nested, line: 1, rule: "builtin", detail: "child_process" },
    ]);
  });

  it("flags a relative import resolving outside the folder", () => {
    const file = join(ROOT, "index.js");
    const deps = fsDeps({ [file]: 'import { helper } from "../other/helper.js";\n' });

    expect(scanLocalPluginFolder(ROOT, deps)).toEqual([
      { file, line: 1, rule: "relative-escape", detail: "../other/helper.js" },
    ]);
  });

  it("accepts a clean folder with a relative import inside it", () => {
    const deps = fsDeps({
      [join(ROOT, "index.js")]: 'import { a } from "./lib/a.js";\nexport const plugin = a;\n',
      [join(ROOT, "lib", "a.js")]: "export const a = () => 1;\n",
    });

    expect(scanLocalPluginFolder(ROOT, deps)).toEqual([]);
  });

  it("ignores node_modules contents and non-source files", () => {
    const deps = fsDeps({
      [join(ROOT, "index.js")]: "export const plugin = () => {};\n",
      [join(ROOT, "node_modules", "dep", "index.js")]: CHILD_PROCESS_CALL,
      [join(ROOT, "README.md")]: CHILD_PROCESS_CALL,
    });

    expect(scanLocalPluginFolder(ROOT, deps)).toEqual([]);
    expect(deps.readFile).toHaveBeenCalledTimes(1);
  });

  it("flags a symlink resolving outside the folder", () => {
    const link = join(ROOT, "secrets.js");
    const deps = fsDeps(
      { [join(ROOT, "index.js")]: "export const plugin = () => {};\n", [OUTSIDE]: "" },
      { [link]: OUTSIDE },
    );

    expect(scanLocalPluginFolder(ROOT, deps)).toEqual([
      { file: link, line: 0, rule: "relative-escape", detail: `symlink secrets.js -> ${OUTSIDE}` },
    ]);
  });

  it("scans a symlinked file inside the folder, resolving its imports from the target", () => {
    const link = join(ROOT, "alias.js");
    const deps = fsDeps(
      { [join(ROOT, "lib", "real.js")]: `${CHILD_PROCESS_CALL}import "../x.js";\n` },
      { [link]: join(ROOT, "lib", "real.js") },
    );

    expect(scanLocalPluginFolder(ROOT, deps)).toEqual([
      { file: link, line: 1, rule: "builtin", detail: "child_process" },
      { file: join(ROOT, "lib", "real.js"), line: 1, rule: "builtin", detail: "child_process" },
    ]);
  });

  it("never enters a symlinked directory, even one inside the folder", () => {
    const loop = join(ROOT, "lib", "loop");
    const deps = fsDeps({ [join(ROOT, "lib", "a.js")]: "export const a = 1;\n" }, { [loop]: ROOT });

    expect(scanLocalPluginFolder(ROOT, deps)).toEqual([]);
    expect(deps.readdir).not.toHaveBeenCalledWith(loop);
  });
});

describe("resolveLocalPluginFolder", () => {
  it("returns the parent of a file entry and a directory entry itself", () => {
    const deps = fsDeps({ [join(ROOT, "index.js")]: "" });

    expect(resolveLocalPluginFolder(join(ROOT, "index.js"), deps)).toBe(ROOT);
    expect(resolveLocalPluginFolder(ROOT, deps)).toBe(ROOT);
  });
});
