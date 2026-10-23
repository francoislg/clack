import { describe, it, expect } from "vitest";
import { resolvePluginName } from "./name.js";

describe("resolvePluginName", () => {
  it("strips the scope from the package name", () => {
    expect(resolvePluginName({ packageJson: { name: "@acme/notes" }, bundledNames: [] })).toEqual({
      ok: true,
      name: "notes",
    });
  });

  it("prefers --name over the package name", () => {
    expect(
      resolvePluginName({
        nameFlag: "memo",
        packageJson: { name: "@acme/notes" },
        bundledNames: [],
      }),
    ).toEqual({ ok: true, name: "memo" });
  });

  it("asks for --name when no name is available", () => {
    const result = resolvePluginName({ packageJson: { version: "1.0.0" }, bundledNames: [] });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("--name") });
  });

  it("asks for --name when package.json is not an object", () => {
    const result = resolvePluginName({ packageJson: "nope", bundledNames: [] });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("--name") });
  });

  it("refuses a name that is not a plain folder name", () => {
    const result = resolvePluginName({ packageJson: { name: "notes.v2" }, bundledNames: [] });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("notes.v2") });
  });

  it("refuses a name that collides with a bundled plugin", () => {
    const result = resolvePluginName({
      packageJson: { name: "trivia" },
      bundledNames: ["idler", "trivia"],
    });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("bundled plugin") });
  });
});
