import { describe, expect, it } from "vitest";
import { closesFence, fenceCloser, fenceOpener } from "./markdownFences.js";

describe("fenceOpener", () => {
  it("reads a backtick opener with its indent and length", () => {
    expect(fenceOpener("  ````")).toEqual({ indent: 2, char: "`", length: 4 });
  });

  it("reads a tilde opener", () => {
    expect(fenceOpener("~~~")).toEqual({ indent: 0, char: "~", length: 3 });
  });

  it("accepts an info string after the fence", () => {
    expect(fenceOpener("```ts")).toEqual({ indent: 0, char: "`", length: 3 });
  });

  it("returns null for a line that is not a fence", () => {
    expect(fenceOpener("some text ```")).toBeNull();
    expect(fenceOpener("``")).toBeNull();
  });
});

describe("fenceCloser", () => {
  it("reads a closer followed only by whitespace", () => {
    expect(fenceCloser("   ```  ")).toEqual({ indent: 3, char: "`", length: 3 });
  });

  it("rejects a closer with trailing text", () => {
    expect(fenceCloser("```ts")).toBeNull();
  });
});

describe("closesFence", () => {
  const open = { indent: 0, char: "`", length: 3 } as const;

  it("is true for the same char with an equal or longer length", () => {
    expect(closesFence(open, { indent: 0, char: "`", length: 3 })).toBe(true);
    expect(closesFence(open, { indent: 2, char: "`", length: 5 })).toBe(true);
  });

  it("is false for another char or a shorter length", () => {
    expect(closesFence(open, { indent: 0, char: "~", length: 3 })).toBe(false);
    expect(closesFence({ ...open, length: 4 }, { indent: 0, char: "`", length: 3 })).toBe(false);
  });
});
