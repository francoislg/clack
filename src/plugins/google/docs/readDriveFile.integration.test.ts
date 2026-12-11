import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../plugins-sdk/testHelpers.js";
import {
  DOCS_DOCUMENTS_URL,
  DRIVE_FILES_URL,
  GOOGLE_DOC_MIME_TYPE,
  GOOGLE_SHORTCUT_MIME_TYPE,
} from "../constants.js";
import { DOCS_API_DISABLED_MESSAGE } from "./docsApi.js";
import { renderTabs } from "./docsMarkdown.js";
import type { DocsTab, StructuralElement } from "./docsSchema.js";
import { PAGE_CHARS } from "../paging.js";
import { createReadDriveFileTool } from "./readDriveFile.js";
import { readArgs } from "./testHelpers.readArgs.js";
import { createFakeConnections, createFakeFiles } from "../testHelpers.connections.js";

const CTX = { sentinel: "turn-context" };
const DOC_ID = "1HandbookDocId_abc";
const SHORTCUT_ID = "1HandbookShortcut_xyz";
const FAQ_TAB_ID = "t.faq";

function response(body: string, status = 200) {
  return { ok: true as const, status, headers: [], body };
}

function paragraph(text: string, style = "NORMAL_TEXT"): StructuralElement {
  return {
    paragraph: {
      elements: [{ textRun: { content: `${text}\n` } }],
      paragraphStyle: { namedStyleType: style },
    },
  };
}

function bullet(text: string): StructuralElement {
  return {
    paragraph: {
      elements: [{ textRun: { content: `${text}\n` } }],
      bullet: { listId: "list.1", nestingLevel: 0 },
    },
  };
}

function cell(text: string) {
  return { content: [paragraph(text)] };
}

const filler = (n: number): string =>
  `Paragraph ${n} of the guide. ${"Teams follow the documented process carefully. ".repeat(12)}`;

/** 120 paragraphs of ~600 characters under several headings, plus a list and a table. */
function guideContent(): StructuralElement[] {
  const headings: [number, string, string][] = [
    [0, "HEADING_2", "Setup"],
    [20, "HEADING_3", "Install"],
    [40, "HEADING_2", "Rollout"],
    [60, "HEADING_3", "Phases"],
    [80, "HEADING_2", "Support"],
    [100, "HEADING_3", "Escalation"],
  ];
  const content: StructuralElement[] = [];
  for (let n = 0; n < 120; n += 1) {
    const heading = headings.find(([at]) => at === n);
    if (heading) content.push(paragraph(heading[2], heading[1]));
    content.push(paragraph(filler(n)));
    if (n === 50) content.push(bullet("First step"), bullet("Second step"));
    if (n === 90) {
      content.push({
        table: {
          tableRows: [
            { tableCells: [cell("Owner"), cell("Channel")] },
            { tableCells: [cell("Support team"), cell("help desk")] },
          ],
        },
      });
    }
  }
  return content;
}

const TABS: DocsTab[] = [
  {
    tabProperties: { tabId: "t.overview", title: "Overview" },
    documentTab: { body: { content: [paragraph("A short overview of the handbook.")] } },
  },
  {
    tabProperties: { tabId: "t.guide", title: "Guide" },
    documentTab: {
      body: { content: guideContent() },
      lists: {
        "list.1": { listProperties: { nestingLevels: [{ glyphType: "GLYPH_TYPE_UNSPECIFIED" }] } },
      },
    },
    childTabs: [
      {
        tabProperties: { tabId: FAQ_TAB_ID, title: "FAQ" },
        documentTab: {
          body: { content: [paragraph("Questions", "HEADING_2"), paragraph("Ask the team.")] },
        },
      },
    ],
  },
];

const guideMarkdown = (): string => {
  const guide = renderTabs(TABS).find((tab) => tab.path === "Guide");
  if (!guide) throw new Error("Guide tab missing");
  return guide.markdown;
};

describe("read_drive_file (integration)", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let tool: ReturnType<typeof createReadDriveFileTool>;
  let docsResponse: ReturnType<typeof response>;

  beforeEach(() => {
    docsResponse = response(JSON.stringify({ documentId: DOC_ID, tabs: TABS }));
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>(async (_ctx, _provider, url) => {
      if (url.startsWith(`${DRIVE_FILES_URL}/${SHORTCUT_ID}?`)) {
        return response(
          JSON.stringify({
            id: SHORTCUT_ID,
            name: "Handbook shortcut",
            mimeType: GOOGLE_SHORTCUT_MIME_TYPE,
            shortcutDetails: { targetId: DOC_ID, targetMimeType: GOOGLE_DOC_MIME_TYPE },
          }),
        );
      }
      if (url.startsWith(`${DRIVE_FILES_URL}/${DOC_ID}?`)) {
        return response(
          JSON.stringify({ id: DOC_ID, name: "Handbook", mimeType: GOOGLE_DOC_MIME_TYPE }),
        );
      }
      if (url.startsWith(`${DOCS_DOCUMENTS_URL}/${DOC_ID}?`)) return docsResponse;
      return response("", 404);
    });
    tool = createReadDriveFileTool({
      connections: createFakeConnections(fetch),
      files: createFakeFiles(),
    });
  });

  it("returns the outline and the first tab's first page for a long Doc", async () => {
    const parsed = parseToolResult(await tool.handler(readArgs({ file: DOC_ID }), CTX));
    expect(parsed.name).toBe("Handbook");
    expect(parsed.outline.map((entry: { tab: string }) => entry.tab)).toEqual([
      "Overview",
      "Guide",
      "Guide / FAQ",
    ]);
    expect(parsed.part).toEqual({ tab: "Overview" });
    expect(parsed.markdown).toBe("A short overview of the handbook.");
    expect(parsed.nextOffset).toBeUndefined();
    expect(parsed.note).toContain("longer than one page");
  });

  it("pages a long tab and continues exactly where each page ended", async () => {
    const first = parseToolResult(
      await tool.handler(readArgs({ file: DOC_ID, tab: "Guide" }), CTX),
    );
    expect(first.part).toEqual({ tab: "Guide" });
    expect(first.offset).toBe(0);
    expect(first.nextOffset).toBeGreaterThan(0);
    expect(first.markdown.length).toBeLessThanOrEqual(PAGE_CHARS);

    let combined = first.markdown;
    let next: number | undefined = first.nextOffset;
    let pages = 1;
    while (next !== undefined) {
      const page = parseToolResult(
        await tool.handler(readArgs({ file: DOC_ID, tab: "Guide", offset: next }), CTX),
      );
      expect(page.offset).toBe(next);
      combined += page.markdown;
      next = page.nextOffset;
      pages += 1;
    }
    expect(pages).toBeGreaterThan(1);
    expect(combined).toBe(guideMarkdown());
    expect(combined).toContain("- First step\n- Second step");
    expect(combined).toContain("| Owner | Channel |");
  });

  it("reads a section with its subheadings and nothing past it", async () => {
    const parsed = parseToolResult(
      await tool.handler(readArgs({ file: DOC_ID, section: "Rollout" }), CTX),
    );
    expect(parsed.part).toEqual({ tab: "Guide", section: "Rollout" });
    expect(parsed.markdown.startsWith("## Rollout")).toBe(true);
    expect(parsed.markdown).toContain("### Phases");
    expect(parsed.markdown).not.toContain("## Setup");
    expect(parsed.markdown).not.toContain("## Support");
  });

  it("reads the tab named in the link", async () => {
    const parsed = parseToolResult(
      await tool.handler(
        readArgs({ file: `https://docs.google.com/document/d/${DOC_ID}/edit?tab=${FAQ_TAB_ID}` }),
        CTX,
      ),
    );
    expect(parsed.part).toEqual({ tab: "Guide / FAQ" });
    expect(parsed.markdown).toBe("## Questions\n\nAsk the team.");
  });

  it("reads a Doc through a shortcut to it", async () => {
    const parsed = parseToolResult(
      await tool.handler(readArgs({ file: SHORTCUT_ID, tab: "Guide / FAQ" }), CTX),
    );
    expect(parsed.id).toBe(SHORTCUT_ID);
    expect(parsed.name).toBe("Handbook shortcut");
    expect(parsed.part).toEqual({ tab: "Guide / FAQ" });
    expect(parsed.markdown).toBe("## Questions\n\nAsk the team.");
  });

  it("reports the Docs API being disabled", async () => {
    docsResponse = response(
      JSON.stringify({ error: { code: 403, details: [{ reason: "SERVICE_DISABLED" }] } }),
      403,
    );
    const result = await tool.handler(readArgs({ file: DOC_ID }), CTX);
    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: DOCS_API_DISABLED_MESSAGE });
  });
});
