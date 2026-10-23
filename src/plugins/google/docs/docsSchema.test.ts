import { describe, it, expect } from "vitest";
import { documentZod } from "./docsSchema.js";

const paragraph = (text: string) => ({
  paragraph: { elements: [{ textRun: { content: `${text}\n` } }] },
});

describe("documentZod", () => {
  it("parses a body with two levels of nested tabs", () => {
    const body = {
      tabs: [
        {
          tabProperties: { tabId: "t.0", title: "Specs" },
          documentTab: { body: { content: [paragraph("Root")] } },
          childTabs: [
            {
              tabProperties: { tabId: "t.1", title: "API" },
              documentTab: {
                body: {
                  content: [
                    {
                      table: {
                        tableRows: [{ tableCells: [{ content: [paragraph("Cell")] }] }],
                      },
                    },
                  ],
                },
              },
              childTabs: [{ tabProperties: { tabId: "t.2", title: "Deep" } }],
            },
          ],
        },
      ],
    };

    const parsed = documentZod.safeParse(body);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.tabs[0]?.childTabs?.[0]?.childTabs?.[0]?.tabProperties?.title).toBe("Deep");
    expect(
      parsed.data?.tabs[0]?.childTabs?.[0]?.documentTab?.body?.content?.[0]?.table?.tableRows?.[0]
        ?.tableCells?.[0]?.content?.[0]?.paragraph?.elements?.[0]?.textRun?.content,
    ).toBe("Cell\n");
  });

  it("rejects a body without tabs", () => {
    expect(documentZod.safeParse({ title: "Doc" }).success).toBe(false);
  });

  it("accepts unknown keys", () => {
    const body = {
      documentId: "abc",
      revisionId: "r1",
      tabs: [
        {
          tabProperties: { tabId: "t.0", title: "Main", index: 0 },
          documentTab: {
            body: {
              content: [
                { sectionBreak: { sectionStyle: {} } },
                {
                  paragraph: {
                    elements: [{ equation: {} }, { textRun: { content: "x\n", foo: 1 } }],
                  },
                },
              ],
            },
            documentStyle: {},
          },
        },
      ],
    };

    const parsed = documentZod.safeParse(body);

    expect(parsed.success).toBe(true);
    expect(
      parsed.data?.tabs[0]?.documentTab?.body?.content?.[1]?.paragraph?.elements?.[1]?.textRun
        ?.content,
    ).toBe("x\n");
  });
});
