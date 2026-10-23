import { describe, it, expect } from "vitest";
import { renderTabs, renderWholeDoc, type RenderedTab } from "./docsMarkdown.js";
import {
  paragraphElementZod,
  structuralElementZod,
  type DocsTab,
  type DocumentTab,
  type ParagraphElement,
  type StructuralElement,
  type TextStyle,
} from "./docsSchema.js";

function run(content: string, textStyle?: TextStyle): ParagraphElement {
  return { textRun: { content, textStyle } };
}

function para(
  elements: ParagraphElement[],
  extra: { style?: string; bullet?: { listId?: string; nestingLevel?: number } } = {},
): StructuralElement {
  return {
    paragraph: {
      elements,
      paragraphStyle: extra.style ? { namedStyleType: extra.style } : undefined,
      bullet: extra.bullet,
    },
  };
}

function text(content: string, style?: string): StructuralElement {
  return para([run(`${content}\n`)], { style });
}

function tab(
  content: StructuralElement[],
  extra: Partial<DocumentTab> = {},
  properties: { tabId?: string; title?: string } = { tabId: "t.0", title: "Main" },
): DocsTab {
  return { tabProperties: properties, documentTab: { body: { content }, ...extra } };
}

function markdownOf(content: StructuralElement[], extra: Partial<DocumentTab> = {}): string {
  return renderTabs([tab(content, extra)])[0]?.markdown ?? "";
}

describe("renderTabs", () => {
  it("renders each heading style", () => {
    const markdown = markdownOf([
      text("Title", "TITLE"),
      text("Subtitle", "SUBTITLE"),
      text("H1", "HEADING_1"),
      text("H2", "HEADING_2"),
      text("H3", "HEADING_3"),
      text("H4", "HEADING_4"),
      text("H5", "HEADING_5"),
      text("H6", "HEADING_6"),
      text("Body", "NORMAL_TEXT"),
    ]);

    expect(markdown).toBe(
      "# Title\n\n## Subtitle\n\n# H1\n\n## H2\n\n### H3\n\n#### H4\n\n##### H5\n\n###### H6\n\nBody",
    );
  });

  it("drops bold and italic from headings but keeps links", () => {
    const [rendered] = renderTabs([
      tab([
        para([run("Bold ", { bold: true }), run("link\n", { link: { url: "https://x.test" } })], {
          style: "HEADING_2",
        }),
      ]),
    ]);

    expect(rendered?.markdown).toBe("## Bold [link](https://x.test)");
    expect(rendered?.headings[0]?.text).toBe("Bold link");
  });

  it("keeps whitespace outside bold, italic and link markers", () => {
    const markdown = markdownOf([
      para([
        run("Plain"),
        run(" bold ", { bold: true }),
        run("and"),
        run(" italic", { italic: true }),
        run(" "),
        run("both ", { bold: true, italic: true }),
        run("   ", { bold: true }),
        run(" a link ", { link: { url: "https://x.test" }, bold: true }),
        run("end\n"),
      ]),
    ]);

    expect(markdown).toBe(
      "Plain **bold** and _italic_ **_both_**     [**a link**](https://x.test) end",
    );
  });

  it("escapes markdown characters and leading block markers", () => {
    const markdown = markdownOf([
      text("a\\b `c` *d* _e_ [f]"),
      text("# not a heading"),
      text("> not a quote"),
      text("- not a list"),
      text("+ not a list"),
      text("12. not numbered"),
      text("Middle # - > 1. stay"),
      text("soft\u000bbreak"),
    ]);

    expect(markdown).toBe(
      [
        "a\\\\b \\`c\\` \\*d\\* \\_e\\_ \\[f\\]",
        "\\# not a heading",
        "\\> not a quote",
        "\\- not a list",
        "\\+ not a list",
        "12\\. not numbered",
        "Middle # - > 1. stay",
        "soft break",
      ].join("\n\n"),
    );
  });

  it("skips empty paragraphs", () => {
    expect(markdownOf([text("A"), text("   "), para([run("\n")]), text("B")])).toBe("A\n\nB");
  });

  it("renders a two-level bulleted list and a numbered list", () => {
    const markdown = markdownOf(
      [
        text("Intro"),
        para([run("One\n")], { bullet: { listId: "bul" } }),
        para([run("Nested\n")], { bullet: { listId: "bul", nestingLevel: 1 } }),
        para([run("Two\n")], { bullet: { listId: "bul", nestingLevel: 0 } }),
        text("Between"),
        para([run("First\n")], { bullet: { listId: "num" } }),
        para([run("Second\n")], { bullet: { listId: "num" } }),
      ],
      {
        lists: {
          bul: {
            listProperties: {
              nestingLevels: [{ glyphSymbol: "●" }, { glyphType: "GLYPH_TYPE_UNSPECIFIED" }],
            },
          },
          num: { listProperties: { nestingLevels: [{ glyphType: "DECIMAL" }] } },
        },
      },
    );

    expect(markdown).toBe("Intro\n\n- One\n    - Nested\n- Two\n\nBetween\n\n1. First\n1. Second");
  });

  it("renders a table and escapes pipes in cells", () => {
    const markdown = markdownOf([
      text("Before"),
      {
        table: {
          tableRows: [
            { tableCells: [{ content: [text("Name")] }, { content: [text("Value")] }] },
            {
              tableCells: [
                { content: [text("a|b")] },
                { content: [text("line one"), text("line two")] },
              ],
            },
            {
              tableCells: [
                { content: [text("c")] },
                { content: [para([run("**", { bold: true }), run("\n")])] },
              ],
            },
          ],
        },
      },
      { table: { tableRows: [] } },
      text("After"),
    ]);

    expect(markdown).toBe(
      [
        "Before",
        "| Name | Value |\n| --- | --- |\n| a\\|b | line one line two |\n| c | **\\*\\*** |",
        "After",
      ].join("\n\n"),
    );
  });

  it("renders images from description, title, or neither", () => {
    const markdown = markdownOf(
      [
        para([{ inlineObjectElement: { inlineObjectId: "desc" } }, run("\n")]),
        para([{ inlineObjectElement: { inlineObjectId: "title" } }, run("\n")]),
        para([{ inlineObjectElement: { inlineObjectId: "none" } }, run("\n")]),
        para([{ inlineObjectElement: { inlineObjectId: "missing" } }, run(" caption\n")]),
      ],
      {
        inlineObjects: {
          desc: {
            inlineObjectProperties: { embeddedObject: { description: "A chart", title: "T" } },
          },
          title: { inlineObjectProperties: { embeddedObject: { title: "Logo" } } },
          none: { inlineObjectProperties: { embeddedObject: {} } },
        },
      },
    );

    expect(markdown).toBe("[image: A chart]\n\n[image: Logo]\n\n[image]\n\n[image] caption");
  });

  it("renders a horizontal rule", () => {
    expect(markdownOf([text("A"), para([{ horizontalRule: {} }, run("\n")]), text("B")])).toBe(
      "A\n\n---\n\nB",
    );
  });

  it("ignores unknown structural and paragraph elements", () => {
    const sectionBreak = structuralElementZod.parse({ sectionBreak: {} });
    const equation = paragraphElementZod.parse({ equation: {} });

    const markdown = markdownOf([
      text("First"),
      sectionBreak,
      para([equation, run("\n")]),
      para([run("Mixed "), equation, run("text\n")]),
      text("Second"),
    ]);

    expect(markdown).toBe("First\n\nMixed text\n\nSecond");
  });

  it("walks nested tabs depth-first with their paths", () => {
    const tabs: DocsTab[] = [
      {
        tabProperties: { tabId: "t.0", title: "Specs" },
        documentTab: { body: { content: [text("Root")] } },
        childTabs: [
          {
            tabProperties: { tabId: "t.1", title: "API" },
            documentTab: { body: { content: [text("Child")] } },
          },
        ],
      },
      { tabProperties: { tabId: "t.2" } },
      {},
    ];

    expect(renderTabs(tabs)).toEqual([
      { id: "t.0", path: "Specs", markdown: "Root", headings: [] },
      { id: "t.1", path: "Specs / API", markdown: "Child", headings: [] },
      { id: "t.2", path: "Untitled tab", markdown: "", headings: [] },
      { id: "", path: "Untitled tab", markdown: "", headings: [] },
    ]);
  });

  it("records heading ranges up to the next heading of the same or higher level", () => {
    const [rendered] = renderTabs([
      tab([
        text("Intro"),
        text("Part A", "HEADING_2"),
        text("Body A"),
        text("Sub 1", "HEADING_3"),
        text("Body 1"),
        text("Sub 2", "HEADING_3"),
        text("Body 2"),
        text("Part B", "HEADING_2"),
        text("Body B"),
      ]),
    ]);
    const markdown = rendered?.markdown ?? "";
    const partA = markdown.indexOf("## Part A");
    const sub1 = markdown.indexOf("### Sub 1");
    const sub2 = markdown.indexOf("### Sub 2");
    const partB = markdown.indexOf("## Part B");

    expect(rendered?.headings).toEqual([
      { level: 2, text: "Part A", start: partA, end: partB },
      { level: 3, text: "Sub 1", start: sub1, end: sub2 },
      { level: 3, text: "Sub 2", start: sub2, end: partB },
      { level: 2, text: "Part B", start: partB, end: markdown.length },
    ]);
    expect(markdown.slice(sub1, sub2)).toBe("### Sub 1\n\nBody 1\n\n");
  });
});

function renderedTab(id: string, path: string, markdown = ""): RenderedTab {
  return { id, path, markdown, headings: [] };
}

describe("renderWholeDoc", () => {
  it("returns an empty string without tabs", () => {
    expect(renderWholeDoc([])).toBe("");
  });

  it("returns a single tab's markdown unchanged", () => {
    expect(renderWholeDoc([renderedTab("t.1", "Only", "# Title\nbody")])).toBe("# Title\nbody");
  });

  it("titles each tab and demotes its headings", () => {
    const result = renderWholeDoc([
      renderedTab("t.1", "One", "# Title\nbody\n##### Deep\n###### Deepest"),
      renderedTab("t.2", "Two", ""),
      renderedTab("t.3", "Two / Child", "## Sub\ntext"),
    ]);
    expect(result).toBe(
      "# One\n\n## Title\nbody\n###### Deep\n###### Deepest\n\n# Two\n\n# Two / Child\n\n### Sub\ntext",
    );
  });
});
