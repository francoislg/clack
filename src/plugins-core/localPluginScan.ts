import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { isWithinOrEqual } from "../pathContainment.js";
import { checkPluginSource, extractSpecifiers, type SourceViolation } from "./pluginSourceCheck.js";

interface EntryKind {
  isDirectory: () => boolean;
  isSymbolicLink: () => boolean;
}

export interface LocalPluginScanDeps {
  readdir: (path: string) => string[];
  readFile: (path: string) => string;
  /** Follows links; used only to tell whether a plugin entry is a directory. */
  stat: (path: string) => { isDirectory: () => boolean };
  lstat: (path: string) => EntryKind;
  realpath: (path: string) => string;
}

export const defaultLocalPluginScanDeps: LocalPluginScanDeps = {
  readdir: (path) => readdirSync(path),
  readFile: (path) => readFileSync(path, "utf8"),
  stat: (path) => statSync(path),
  lstat: (path) => lstatSync(path),
  realpath: (path) => realpathSync(path),
};

export interface LocalPluginViolation {
  /** Absolute path of the offending file (or symlink). */
  file: string;
  /** 0 for a symlink violation, which has no line. */
  line: number;
  rule: SourceViolation["rule"] | "relative-escape";
  detail: string;
}

const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
]);

/** The folder a local plugin entry lives in: the entry itself when it is a directory. */
export function resolveLocalPluginFolder(
  entryAbsPath: string,
  deps: LocalPluginScanDeps = defaultLocalPluginScanDeps,
): string {
  return deps.stat(entryAbsPath).isDirectory() ? entryAbsPath : dirname(entryAbsPath);
}

interface SourceFile {
  /** Path as found under the plugin folder. */
  file: string;
  /** Canonical path, which relative specifiers resolve from. */
  real: string;
}

interface Walk {
  root: string;
  realRoot: string;
  files: SourceFile[];
  violations: LocalPluginViolation[];
}

function walk(dir: string, state: Walk, deps: LocalPluginScanDeps): void {
  for (const name of [...deps.readdir(dir)].sort()) {
    if (name === "node_modules") continue;
    const path = join(dir, name);
    const kind = deps.lstat(path);
    if (kind.isSymbolicLink()) {
      const target = deps.realpath(path);
      if (!isWithinOrEqual(target, state.realRoot)) {
        state.violations.push({
          file: path,
          line: 0,
          rule: "relative-escape",
          detail: `symlink ${relative(state.root, path)} -> ${target}`,
        });
      } else if (!deps.lstat(target).isDirectory() && SOURCE_EXTENSIONS.has(extname(name))) {
        state.files.push({ file: path, real: target });
      }
    } else if (kind.isDirectory()) {
      walk(path, state, deps);
    } else if (SOURCE_EXTENSIONS.has(extname(name))) {
      state.files.push({ file: path, real: join(state.realRoot, relative(state.root, path)) });
    }
  }
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

function relativeEscapes(
  { file, real }: SourceFile,
  source: string,
  realRoot: string,
): LocalPluginViolation[] {
  return extractSpecifiers(source)
    .filter(({ specifier }) => isRelativeSpecifier(specifier))
    .filter(({ specifier }) => !isWithinOrEqual(resolve(dirname(real), specifier), realRoot))
    .map(({ specifier, line }) => ({ file, line, rule: "relative-escape", detail: specifier }));
}

/**
 * Check every source file under a local plugin's folder (`node_modules` skipped): the
 * plugin source rules, relative imports that resolve outside the folder, and symlinks
 * pointing outside it. Symlinked directories are never entered.
 */
export function scanLocalPluginFolder(
  dir: string,
  deps: LocalPluginScanDeps = defaultLocalPluginScanDeps,
): LocalPluginViolation[] {
  const root = resolve(dir);
  const state: Walk = { root, realRoot: deps.realpath(root), files: [], violations: [] };
  walk(root, state, deps);
  for (const sourceFile of state.files) {
    const source = deps.readFile(sourceFile.file);
    const found = [
      ...checkPluginSource(source).map((v) => ({ file: sourceFile.file, ...v })),
      ...relativeEscapes(sourceFile, source, state.realRoot),
    ].sort((a, b) => a.line - b.line);
    state.violations.push(...found);
  }
  return state.violations;
}
