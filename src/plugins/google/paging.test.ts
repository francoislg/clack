import { describe, expect, it } from "vitest";
import { PAGE_CHARS, pageFields, pageOf } from "./paging.js";
import type { Page } from "./paging.js";

function expectError<T>(result: { ok: true; value: T } | { ok: false; error: string }): string {
  if (result.ok) throw new Error("expected an error");
  return result.error;
}

function expectValue<T>(result: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("pageOf", () => {
  it("returns short text whole", () => {
    expect(expectValue(pageOf("short", 0))).toEqual({
      text: "short",
      offset: 0,
      totalChars: 5,
    });
  });

  it("returns exactly one page with no next offset", () => {
    const text = "a".repeat(PAGE_CHARS);
    const page = expectValue(pageOf(text, 0));
    expect(page.text).toHaveLength(PAGE_CHARS);
    expect(page.nextOffset).toBeUndefined();
  });

  it("cuts one character over a page at the page limit", () => {
    const page = expectValue(pageOf("a".repeat(PAGE_CHARS + 1), 0));
    expect(page.text).toHaveLength(PAGE_CHARS);
    expect(page.nextOffset).toBe(PAGE_CHARS);
  });

  it("cuts after the last newline before the limit", () => {
    const first = `${"a".repeat(30_000)}\n`;
    const text = `${first}${"b".repeat(40_000)}`;
    const page = expectValue(pageOf(text, 0));
    expect(page.text).toBe(first);
    expect(page.nextOffset).toBe(first.length);
    expect(text[page.nextOffset ?? 0]).toBe("b");
  });

  it("cuts a single long line at the page limit", () => {
    const text = "x".repeat(70_000);
    const page = expectValue(pageOf(text, 0));
    expect(page.text).toHaveLength(PAGE_CHARS);
    expect(page.nextOffset).toBe(PAGE_CHARS);
    const rest = expectValue(pageOf(text, PAGE_CHARS));
    expect(rest.text).toHaveLength(20_000);
    expect(rest.nextOffset).toBeUndefined();
  });

  it("pages a long text to the end", () => {
    const text = "y".repeat(120_000);
    const pages: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page: Page = expectValue(pageOf(text, offset));
      pages.push(page.text);
      offset = page.nextOffset;
    }
    expect(pages.map((p) => p.length)).toEqual([50_000, 50_000, 20_000]);
    expect(pages.join("")).toBe(text);
  });

  it("refuses an offset past the end", () => {
    expect(expectError(pageOf("abc", 3))).toBe(
      "Offset 3 is past the end of this text (3 characters).",
    );
    expect(expectError(pageOf("abc", 10))).toBe(
      "Offset 10 is past the end of this text (3 characters).",
    );
  });

  it("returns an empty part at offset 0", () => {
    expect(expectValue(pageOf("", 0))).toEqual({ text: "", offset: 0, totalChars: 0 });
  });
});

describe("pageFields", () => {
  it("returns the offset, next offset and total length", () => {
    expect(pageFields({ text: "page", offset: 10, nextOffset: 14, totalChars: 30 })).toEqual({
      offset: 10,
      nextOffset: 14,
      totalChars: 30,
    });
  });

  it("leaves nextOffset out when there is none", () => {
    const fields = pageFields({ text: "end", offset: 27, totalChars: 30 });
    expect(fields).toStrictEqual({ offset: 27, totalChars: 30 });
    expect("nextOffset" in fields).toBe(false);
  });
});
