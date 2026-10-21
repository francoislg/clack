import { describe, expect, it } from "vitest";
import { checkPluginSource, extractSpecifiers } from "./pluginSourceCheck.js";

const rules = (source: string): string[] =>
  checkPluginSource(source).map((v) => `${v.rule}:${v.detail}`);

describe("checkPluginSource", () => {
  it("flags process member access", () => {
    expect(rules("const x = process.env.X;")).toEqual(["identifier:process"]);
  });

  it("flags destructuring from process", () => {
    expect(rules("const { env } = process;")).toEqual(["identifier:process"]);
  });

  it("flags globalThis", () => {
    expect(rules("globalThis.foo = 1;")).toEqual(["identifier:globalThis"]);
  });

  it("flags eval and Function", () => {
    expect(rules('eval("1");')).toEqual(["identifier:eval"]);
    expect(rules('const f = new Function("x");')).toEqual(["identifier:Function"]);
  });

  it("ignores banned words in comments, strings and template text", () => {
    expect(rules("// process\nconst a = 1;")).toEqual([]);
    expect(rules("/* process\n globalThis */ const a = 1;")).toEqual([]);
    expect(rules("const a = \"process\"; const b = 'eval';")).toEqual([]);
    expect(rules("const a = `process ${1} global`;")).toEqual([]);
  });

  it("flags banned identifiers inside template expressions", () => {
    expect(rules("const a = `x ${process.env.X} y`;")).toEqual(["identifier:process"]);
    expect(rules("const a = `x ${`n ${eval} m`} y`;")).toEqual(["identifier:eval"]);
  });

  it("flags disallowed builtins in every specifier form", () => {
    expect(rules('import fs from "node:fs";')).toEqual(["builtin:node:fs"]);
    expect(rules('import fs from "fs";')).toEqual(["builtin:fs"]);
    expect(rules('import { readFile } from "fs/promises";')).toEqual(["builtin:fs/promises"]);
    expect(rules('use(require("node:process"));')).toEqual(["builtin:node:process"]);
    expect(rules('use(import("node:os"));')).toEqual(["builtin:node:os"]);
    expect(rules('use(require("child_process"));')).toEqual(["builtin:child_process"]);
  });

  it("allows type-only imports of disallowed builtins", () => {
    expect(rules('import type { FSWatcher } from "node:fs";')).toEqual([]);
  });

  it("allows permitted builtins, packages and local files", () => {
    expect(rules('import { join } from "node:path";')).toEqual([]);
    expect(rules('import assert from "node:assert/strict";')).toEqual([]);
    expect(rules('import { createHash } from "node:crypto";')).toEqual([]);
    expect(rules('import { z } from "zod";')).toEqual([]);
    expect(rules('import x from "./local.js";')).toEqual([]);
  });

  it("flags computed specifiers", () => {
    expect(rules("use(require(name));")).toEqual(["computed-specifier:require(...)"]);
    expect(rules("use(import(`./${n}.js`));")).toEqual(["computed-specifier:import(...)"]);
  });

  it("flags URL specifiers", () => {
    expect(rules('use(import("data:text/javascript,1"));')).toEqual([
      "url-specifier:data:text/javascript,1",
    ]);
    expect(rules('use(require("file:///x"));')).toEqual(["url-specifier:file:///x"]);
  });

  it("allows banned names as property access", () => {
    expect(rules("const a = foo.process;")).toEqual([]);
  });

  it("ignores banned words inside regex literals", () => {
    expect(rules("const ok = /process/.test(s);")).toEqual([]);
  });

  it("reports 1-based line numbers", () => {
    const source = [
      'import { join } from "node:path";',
      "// process",
      'import fs from "node:fs";',
      "",
      "const a = `line ${1}",
      "${process.env.X}`;",
    ].join("\n");
    expect(checkPluginSource(source)).toEqual([
      { line: 3, rule: "builtin", detail: "node:fs" },
      { line: 6, rule: "identifier", detail: "process" },
    ]);
  });
});

describe("extractSpecifiers", () => {
  it("returns literal import, export-from, import() and require() specifiers with lines", () => {
    const dynamicImport = "import";
    const source = [
      'import { a } from "./a.js";',
      'export { b } from "../b.js";',
      `const c = ${dynamicImport}("./c.js");`,
      'require("./d.js");',
    ].join("\n");

    expect(extractSpecifiers(source)).toEqual([
      { specifier: "./a.js", line: 1 },
      { specifier: "../b.js", line: 2 },
      { specifier: "./c.js", line: 3 },
      { specifier: "./d.js", line: 4 },
    ]);
  });

  it("ignores specifier-like text in comments and plain strings", () => {
    const source = [
      '// import { x } from "../outside.js";',
      '/* require("../outside.js") */',
      "const s = \"import x from '../outside.js'\";",
      'const t = "../outside.js";',
    ].join("\n");

    expect(extractSpecifiers(source)).toEqual([]);
  });
});
