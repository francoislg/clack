import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../plugins-sdk/sdk.js";
import { DRIVE_FILES_URL, GOOGLE_DOC_MIME_TYPE, GOOGLE_SHORTCUT_MIME_TYPE } from "../constants.js";
import { describeMimeType } from "./driveFileTypes.js";
import { fetchGoogle, parseGoogleJson, type GoogleResult } from "../googleApi.js";
import { fetchDocumentTabs } from "./docsApi.js";
import { renderTabs, renderWholeDoc, type RenderedTab } from "./docsMarkdown.js";
import { buildOutline, PAGE_CHARS, pageOf, parseDocTab, selectPart } from "./docParts.js";

/** Matches a Google Docs link; group 1 is the file id. */
export const GOOGLE_DOC_URL_PATTERN =
  /https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/;

const BARE_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

const metadataZod = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  mimeType: z.string().optional(),
  shortcutDetails: z
    .object({ targetId: z.string().optional(), targetMimeType: z.string().optional() })
    .optional(),
});

/** Extract a Drive file id from a Docs link or a bare id; null when neither. */
export function parseDocId(doc: string): string | null {
  const trimmed = doc.trim();
  const match = GOOGLE_DOC_URL_PATTERN.exec(trimmed);
  if (match) return match[1] ?? null;
  return BARE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Fetch a file's metadata and resolve the Google Doc to read: the file itself, or a shortcut's target. */
async function fetchDocMetadata(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  id: string,
): Promise<GoogleResult<{ name: string | undefined; docId: string }>> {
  const fetched = await fetchGoogle(
    sdk,
    ctx,
    `${DRIVE_FILES_URL}/${encodeURIComponent(id)}?fields=id,name,mimeType,shortcutDetails(targetId,targetMimeType)&supportsAllDrives=true`,
    { hideMissing: true },
  );
  if (!fetched.ok) return fetched;
  const parsed = parseGoogleJson(fetched.value, metadataZod);
  if (!parsed.ok) return parsed;
  const { name, mimeType, shortcutDetails } = parsed.value;
  const targetId = shortcutDetails?.targetId;
  if (mimeType === GOOGLE_SHORTCUT_MIME_TYPE && targetId === undefined) {
    return {
      ok: false,
      error: "Only Google Docs are supported; this shortcut's target is not available.",
    };
  }
  const isShortcut = mimeType === GOOGLE_SHORTCUT_MIME_TYPE && targetId !== undefined;
  const effectiveMimeType = isShortcut ? shortcutDetails?.targetMimeType : mimeType;
  if (effectiveMimeType !== GOOGLE_DOC_MIME_TYPE) {
    const subject = isShortcut ? "this shortcut points to" : "this file is";
    return {
      ok: false,
      error: `Only Google Docs are supported; ${subject} ${describeMimeType(effectiveMimeType)}.`,
    };
  }
  return { ok: true, value: { name, docId: isShortcut ? targetId : id } };
}

type ToolResult = ReturnType<typeof textResult>;

/** The text of a part and what it is: a tab, and optionally a section of it. */
interface PartInput {
  markdown: string;
  tab: { path: string };
  section?: { text: string };
}

interface DocRef {
  id: string;
  name: string | undefined;
}

/** Fetch the Doc's metadata and tabs, rendered to Markdown. */
async function loadDoc(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  id: string,
): Promise<GoogleResult<{ name: string | undefined; tabs: RenderedTab[] }>> {
  const meta = await fetchDocMetadata(sdk, ctx, id);
  if (!meta.ok) return meta;
  const fetched = await fetchDocumentTabs(sdk, ctx, meta.value.docId);
  if (!fetched.ok) return fetched;
  return { ok: true, value: { name: meta.value.name, tabs: renderTabs(fetched.value) } };
}

/** The whole Doc when it fits on one page, else its outline and the first tab's first page. */
function readWholeOrOutline(doc: DocRef, tabs: readonly RenderedTab[]): ToolResult {
  const whole = renderWholeDoc(tabs);
  if (whole.length <= PAGE_CHARS) return textResult({ ...doc, markdown: whole });
  const first = tabs[0];
  const page = pageOf(first?.markdown ?? "", 0);
  if (!page.ok) return errorResult(page.error);
  const { outline, note: outlineNote } = buildOutline(tabs);
  const { markdown, nextOffset, totalChars } = page.value;
  return textResult({
    ...doc,
    outline,
    ...(outlineNote && { outlineNote }),
    part: { tab: first?.path ?? "" },
    markdown,
    ...(nextOffset !== undefined && { nextOffset }),
    totalChars,
    note: "This Doc is longer than one page. Read a part with tab and/or section, and continue a long part with offset set to nextOffset.",
  });
}

/** One page of a selected part, starting at `offset`. */
function readPart(doc: DocRef, part: PartInput, offset: number): ToolResult {
  const page = pageOf(part.markdown, offset);
  if (!page.ok) return errorResult(page.error);
  const { markdown, nextOffset, totalChars } = page.value;
  return textResult({
    ...doc,
    part: { tab: part.tab.path, ...(part.section && { section: part.section.text }) },
    markdown,
    offset,
    ...(nextOffset !== undefined && { nextOffset }),
    totalChars,
  });
}

/** The first tab as a part, or an empty part when the Doc has no tabs. */
function firstTabPart(tabs: readonly RenderedTab[]): PartInput {
  const first = tabs[0];
  return { markdown: first?.markdown ?? "", tab: { path: first?.path ?? "" } };
}

/** The `read_doc` tool: read one of the requester's Google Docs as Markdown, by part. */
export function createReadDocTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "read_doc",
    "Read one of the requester's Google Docs as Markdown, by Docs link or file id. Call it with only `doc` first: a short Doc comes back whole; a longer one returns an outline (tabs and headings with their sizes) and its first page. Then read a part with `tab` (a tab's title, path or id; a link's tab is used by default) and/or `section` (a heading, read with its subheadings), and continue a part longer than one page (50,000 characters) with `offset` set to the returned `nextOffset`, repeating the same `tab` and `section`. Outside a DM, quote only what answers the question: the conversation's other members see the answer. A Doc read here stays re-readable by later turns in this thread, through the same person's access.",
    {
      doc: z.string().min(1).describe("A Google Docs link or file id."),
      tab: z
        .string()
        .min(1)
        .optional()
        .describe("A tab's title, path (Parent / Child) or id. Defaults to the link's tab."),
      section: z
        .string()
        .min(1)
        .optional()
        .describe("A heading; its content and subheadings are read."),
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Character position within the selected part, from a previous nextOffset."),
    },
    async (args, ctx) => {
      const id = parseDocId(args.doc);
      if (!id) {
        return errorResult("Give a Google Docs link (docs.google.com/document/d/…) or a file id.");
      }
      const loaded = await loadDoc(sdk, ctx, id);
      if (!loaded.ok) return errorResult(loaded.error);
      const { tabs } = loaded.value;
      const doc: DocRef = { id, name: loaded.value.name };

      const tab = args.tab ?? parseDocTab(args.doc) ?? undefined;
      if (tab === undefined && args.section === undefined) {
        if (args.offset === undefined) return readWholeOrOutline(doc, tabs);
        return readPart(doc, firstTabPart(tabs), args.offset);
      }
      const selected = selectPart(tabs, { tab, section: args.section });
      if (!selected.ok) return errorResult(selected.error);
      return readPart(doc, selected.value, args.offset ?? 0);
    },
  );
}
