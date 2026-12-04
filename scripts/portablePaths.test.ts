import { describe, expect, it } from "vitest";
import { findNonPortablePaths } from "./portablePaths.js";

describe("findNonPortablePaths", () => {
  it("accepts ordinary paths, including '+' topic folders", () => {
    expect(
      findNonPortablePaths([
        "src/index.ts",
        "data/default_configuration/user/topics/clack+history/history.md",
        "docs/plugin-connections.md",
      ]),
    ).toEqual([]);
  });

  it.each([":", "<", ">", '"', "|", "?", "*", "\\", "\u0001"])(
    "rejects a name containing %j",
    (character) => {
      const path = `data/topics/clack${character}history/history.md`;
      expect(findNonPortablePaths([path])).toEqual([
        `${path}: contains ${JSON.stringify(character)}, which Windows forbids`,
      ]);
    },
  );

  it("rejects Windows device names, with or without an extension, in any case", () => {
    expect(findNonPortablePaths(["docs/con.md", "src/AUX/x.ts", "LPT1"])).toHaveLength(3);
    expect(findNonPortablePaths(["docs/console.md", "src/com10.ts"])).toEqual([]);
  });

  it("rejects a name ending with a dot or a space", () => {
    expect(findNonPortablePaths(["docs/notes./a.md", "docs/b.md "])).toHaveLength(2);
  });

  it("rejects two files differing only by case", () => {
    expect(findNonPortablePaths(["docs/Readme.md", "docs/README.md"])).toEqual([
      "docs/README.md: docs/README.md differs from docs/Readme.md only by case",
    ]);
  });

  it("rejects two folders differing only by case, even with different files in them", () => {
    expect(findNonPortablePaths(["Docs/a.md", "docs/b.md"])).toEqual([
      "docs/b.md: docs differs from Docs only by case",
    ]);
  });

  it("reports a path once even when it has several problems", () => {
    expect(findNonPortablePaths(["a/b:c/con"])).toHaveLength(1);
  });
});
