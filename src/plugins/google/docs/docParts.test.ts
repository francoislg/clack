import { describe, expect, it } from "vitest";
import type { RenderedHeading, RenderedTab } from "./docsMarkdown.js";
import {
  MAX_OUTLINE_HEADINGS,
  PAGE_CHARS,
  buildOutline,
  pageOf,
  parseDocTab,
  selectPart,
} from "./docParts.js";
import type { Page } from "./docParts.js";

/** A heading whose section runs from `# text` to `endBefore` (or the end of the markdown). */
function heading(
  markdown: string,
  level: number,
  text: string,
  endBefore?: string,
): RenderedHeading {
  const start = markdown.indexOf(`${"#".repeat(level)} ${text}\n`);
  const end = endBefore === undefined ? markdown.length : markdown.indexOf(endBefore, start + 1);
  return { level, text, start, end };
}

function tab(
  id: string,
  path: string,
  markdown = "",
  headings: RenderedHeading[] = [],
): RenderedTab {
  return { id, path, markdown, headings };
}

function expectError<T>(result: { ok: true; value: T } | { ok: false; error: string }): string {
  if (result.ok) throw new Error("expected an error");
  return result.error;
}

function expectValue<T>(result: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

describe("parseDocTab", () => {
  it("reads the tab query parameter", () => {
    expect(parseDocTab("https://docs.google.com/document/d/abc/edit?tab=t.abc123")).toBe(
      "t.abc123",
    );
  });

  it("returns null for a link with only a heading fragment", () => {
    expect(parseDocTab("https://docs.google.com/document/d/abc/edit#heading=h.xyz")).toBeNull();
  });

  it("returns null for a bare id", () => {
    expect(parseDocTab("1AbCdEf")).toBeNull();
  });
});

describe("selectPart: tabs", () => {
  const tabs = [
    tab("t.1", "Overview", "overview body"),
    tab("t.2", "Plans / Rollout", "rollout body"),
    tab("t.3", "A / Notes", "a notes"),
    tab("t.4", "B / Notes", "b notes"),
  ];

  it("selects a tab by id", () => {
    const part = expectValue(selectPart(tabs, { tab: "t.2" }));
    expect(part.tab.id).toBe("t.2");
    expect(part.markdown).toBe("rollout body");
    expect(part.section).toBeUndefined();
  });

  it("selects a tab by full path", () => {
    expect(expectValue(selectPart(tabs, { tab: "Plans / Rollout" })).tab.id).toBe("t.2");
  });

  it("selects a tab by its title", () => {
    expect(expectValue(selectPart(tabs, { tab: "Rollout" })).tab.id).toBe("t.2");
  });

  it("matches case-insensitively", () => {
    expect(expectValue(selectPart(tabs, { tab: "  overview " })).tab.id).toBe("t.1");
  });

  it("refuses a title shared by two nested tabs", () => {
    expect(expectError(selectPart(tabs, { tab: "Notes" }))).toBe(
      'Tab "Notes" matches several tabs: A / Notes (t.3), B / Notes (t.4). Pass the full path or the tab id.',
    );
  });

  it("lists the tabs for an unknown tab", () => {
    expect(expectError(selectPart(tabs, { tab: "Missing" }))).toBe(
      'No tab "Missing". Tabs: Overview (t.1), Plans / Rollout (t.2), A / Notes (t.3), B / Notes (t.4)',
    );
  });

  it("asks for a tab or a section when neither is given", () => {
    expect(expectError(selectPart(tabs, {}))).toBe("Select a tab or a section.");
  });
});

describe("selectPart: sections", () => {
  const mainMd = "## Intro\nhello\n### Sub one\none\n### Sub two\ntwo\n## Next\nnext\n";
  const main = tab("t.1", "Main", mainMd, [
    heading(mainMd, 2, "Intro", "## Next"),
    heading(mainMd, 3, "Sub one", "### Sub two"),
    heading(mainMd, 3, "Sub two", "## Next"),
    heading(mainMd, 2, "Next"),
  ]);
  const rollMd = "## Roll\nroll\n## Rollout\nrollout\n";
  const roll = tab("t.2", "Roll tab", rollMd, [
    heading(rollMd, 2, "Roll", "## Rollout"),
    heading(rollMd, 2, "Rollout"),
  ]);
  const planMd = "## Rollout plan\nplan\n## Next\nother next\n";
  const plan = tab("t.3", "Plan tab", planMd, [
    heading(planMd, 2, "Rollout plan", "## Next"),
    heading(planMd, 2, "Next"),
  ]);

  it("returns a section with its subsections", () => {
    const part = expectValue(selectPart([main], { section: "Intro" }));
    expect(part.section?.text).toBe("Intro");
    expect(part.markdown).toBe("## Intro\nhello\n### Sub one\none\n### Sub two\ntwo\n");
  });

  it("prefers an exact match over a prefix match", () => {
    const part = expectValue(selectPart([roll], { section: "roll" }));
    expect(part.section?.text).toBe("Roll");
    expect(part.markdown).toBe("## Roll\nroll\n");
  });

  it("falls back to a prefix match", () => {
    const part = expectValue(selectPart([plan], { section: "Roll" }));
    expect(part.section?.text).toBe("Rollout plan");
    expect(part.tab.id).toBe("t.3");
  });

  it("refuses a section found in several tabs", () => {
    expect(expectError(selectPart([main, plan], { section: "Next" }))).toBe(
      'Section "Next" matches several headings: Main › Next, Plan tab › Next. Add tab, or use a more exact heading.',
    );
  });

  it("resolves an ambiguous section once a tab is given", () => {
    const part = expectValue(selectPart([main, plan], { tab: "Plan tab", section: "Next" }));
    expect(part.markdown).toBe("## Next\nother next\n");
  });

  it("lists each match's offset when a tab is given and two of its headings match", () => {
    const dupMd = "# One\n## Overview\na\n# Two\n## Overview\nb\n";
    const dup = tab("t.5", "Dup", dupMd, [
      { level: 2, text: "Overview", start: 6, end: 20 },
      { level: 2, text: "Overview", start: 26, end: dupMd.length },
    ]);
    expect(expectError(selectPart([dup], { tab: "Dup", section: "Overview" }))).toBe(
      'Section "Overview" matches several headings in tab "Dup": Overview (offset 6), Overview (offset 26). Use a more exact heading, or read the tab from one of these offsets.',
    );
  });

  it("lists the tab's headings for an unknown section in a tab", () => {
    expect(expectError(selectPart([main, plan], { tab: "Main", section: "Missing" }))).toBe(
      'No section "Missing" in tab "Main". Headings: Intro, Sub one, Sub two, Next',
    );
  });

  it("lists every heading for an unknown section without a tab", () => {
    expect(expectError(selectPart([roll, plan], { section: "Missing" }))).toBe(
      'No section "Missing". Headings: Roll tab › Roll, Roll tab › Rollout, Plan tab › Rollout plan, Plan tab › Next',
    );
  });
});

describe("pageOf", () => {
  it("returns short text whole", () => {
    expect(expectValue(pageOf("short", 0))).toEqual({
      markdown: "short",
      offset: 0,
      totalChars: 5,
    });
  });

  it("returns exactly one page with no next offset", () => {
    const text = "a".repeat(PAGE_CHARS);
    const page = expectValue(pageOf(text, 0));
    expect(page.markdown).toHaveLength(PAGE_CHARS);
    expect(page.nextOffset).toBeUndefined();
  });

  it("cuts one character over a page at the page limit", () => {
    const page = expectValue(pageOf("a".repeat(PAGE_CHARS + 1), 0));
    expect(page.markdown).toHaveLength(PAGE_CHARS);
    expect(page.nextOffset).toBe(PAGE_CHARS);
  });

  it("cuts after the last newline before the limit", () => {
    const first = `${"a".repeat(30_000)}\n`;
    const text = `${first}${"b".repeat(40_000)}`;
    const page = expectValue(pageOf(text, 0));
    expect(page.markdown).toBe(first);
    expect(page.nextOffset).toBe(first.length);
    expect(text[page.nextOffset ?? 0]).toBe("b");
  });

  it("cuts a single long line at the page limit", () => {
    const text = "x".repeat(70_000);
    const page = expectValue(pageOf(text, 0));
    expect(page.markdown).toHaveLength(PAGE_CHARS);
    expect(page.nextOffset).toBe(PAGE_CHARS);
    const rest = expectValue(pageOf(text, PAGE_CHARS));
    expect(rest.markdown).toHaveLength(20_000);
    expect(rest.nextOffset).toBeUndefined();
  });

  it("pages a long text to the end", () => {
    const text = "y".repeat(120_000);
    const pages: string[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const page: Page = expectValue(pageOf(text, offset));
      pages.push(page.markdown);
      offset = page.nextOffset;
    }
    expect(pages.map((p) => p.length)).toEqual([50_000, 50_000, 20_000]);
    expect(pages.join("")).toBe(text);
  });

  it("refuses an offset past the end", () => {
    expect(expectError(pageOf("abc", 3))).toBe(
      "Offset 3 is past the end of this part (3 characters).",
    );
    expect(expectError(pageOf("abc", 10))).toBe(
      "Offset 10 is past the end of this part (3 characters).",
    );
  });

  it("returns an empty part at offset 0", () => {
    expect(expectValue(pageOf("", 0))).toEqual({ markdown: "", offset: 0, totalChars: 0 });
  });
});

describe("buildOutline", () => {
  it("lists every heading with its section size", () => {
    const md = "## A\naa\n## B\nb\n";
    const result = buildOutline([
      tab("t.1", "One", md, [heading(md, 2, "A", "## B"), heading(md, 2, "B")]),
    ]);
    expect(result).toEqual({
      outline: [
        {
          tab: "One",
          id: "t.1",
          chars: md.length,
          headings: [
            { level: 2, text: "A", chars: 8 },
            { level: 2, text: "B", chars: 7 },
          ],
        },
      ],
    });
  });

  const headingsOf = (count: number): RenderedHeading[] =>
    Array.from({ length: count }, (_, i) => ({ level: 2, text: `H${i}`, start: i, end: i + 1 }));

  it("caps the headings across tabs and notes the total", () => {
    const result = buildOutline([
      tab("t.1", "One", "x", headingsOf(200)),
      tab("t.2", "Two", "y", headingsOf(500)),
      tab("t.3", "Three", "z", headingsOf(500)),
    ]);
    expect(result.outline.map((t) => t.headings.length)).toEqual([200, 100, 0]);
    expect(result.outline[2]?.tab).toBe("Three");
    expect(result.note).toBe(`Outline lists the first ${MAX_OUTLINE_HEADINGS} of 1200 headings.`);
  });

  it("lists exactly MAX_OUTLINE_HEADINGS headings without a note", () => {
    const result = buildOutline([tab("t.1", "One", "x", headingsOf(MAX_OUTLINE_HEADINGS))]);
    expect(result.outline[0]?.headings).toHaveLength(MAX_OUTLINE_HEADINGS);
    expect(result.note).toBeUndefined();
  });

  it("caps one heading over MAX_OUTLINE_HEADINGS and notes the total", () => {
    const result = buildOutline([tab("t.1", "One", "x", headingsOf(MAX_OUTLINE_HEADINGS + 1))]);
    expect(result.outline[0]?.headings).toHaveLength(300);
    expect(result.note).toBe("Outline lists the first 300 of 301 headings.");
  });
});
