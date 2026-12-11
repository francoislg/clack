import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../plugins-sdk/sdk.js";
import { DRIVE_FILES_URL, GOOGLE_PROVIDER_KEY, GOOGLE_SHORTCUT_MIME_TYPE } from "../constants.js";
import { describeMimeType, readingOf } from "./driveFileTypes.js";
import {
  NO_ACCESS_MESSAGE,
  googleStatusError,
  readGoogleJson,
  type GoogleResult,
} from "../googleApi.js";
import { fetchDocumentTabs } from "./docsApi.js";
import { renderTabs, renderWholeDoc, type RenderedTab } from "./docsMarkdown.js";
import { buildOutline, parseDocTab, selectPart } from "./docParts.js";
import { PAGE_CHARS, pageFields, pageOf } from "../paging.js";

/** Matches a Google Docs link; group 1 is the file id. */
export const GOOGLE_DOC_URL_PATTERN =
  /https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/;

/** Matches a Drive file or Google Slides link; group 1 is the file id. */
export const GOOGLE_DRIVE_FILE_URL_PATTERN =
  /https:\/\/(?:drive\.google\.com\/(?:file\/(?:u\/\d+\/)?d\/|open\?id=)|docs\.google\.com\/presentation\/(?:u\/\d+\/)?d\/)([A-Za-z0-9_-]+)/;

const BARE_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

/** The largest Drive file the tool downloads. */
const MAX_DRIVE_DOWNLOAD_BYTES = 25 * 1024 * 1024;

const TOO_LARGE_NOTE = "This file is larger than 25 MB, too large to open. Share the link instead.";

const METADATA_FIELDS =
  "id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink,shortcutDetails(targetId,targetMimeType)";

const metadataZod = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  mimeType: z.string().optional(),
  size: z.string().optional(),
  md5Checksum: z.string().optional(),
  modifiedTime: z.string().optional(),
  webViewLink: z.string().optional(),
  shortcutDetails: z
    .object({ targetId: z.string().optional(), targetMimeType: z.string().optional() })
    .optional(),
});

type Metadata = z.infer<typeof metadataZod>;

/** Extract a Drive file id from a Docs, Slides or Drive file link, or a bare id; null when none. */
export function parseDriveFileId(input: string): string | null {
  const trimmed = input.trim();
  const match = GOOGLE_DOC_URL_PATTERN.exec(trimmed) ?? GOOGLE_DRIVE_FILE_URL_PATTERN.exec(trimmed);
  if (match) return match[1] ?? null;
  return BARE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

function fetchMetadata(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  id: string,
): Promise<GoogleResult<Metadata>> {
  return readGoogleJson(
    sdk,
    ctx,
    `${DRIVE_FILES_URL}/${encodeURIComponent(id)}?fields=${METADATA_FIELDS}&supportsAllDrives=true`,
    metadataZod,
    { hideMissing: true },
  );
}

/** A file's metadata, a shortcut resolved to its target's id and type. */
interface ResolvedFile {
  meta: Metadata;
  /** The id and type to read: the file's own, or a shortcut's target's. */
  id: string;
  mimeType: string | undefined;
  isShortcut: boolean;
}

function resolveShortcut(id: string, meta: Metadata): GoogleResult<ResolvedFile> {
  if (meta.mimeType !== GOOGLE_SHORTCUT_MIME_TYPE) {
    return { ok: true, value: { meta, id, mimeType: meta.mimeType, isShortcut: false } };
  }
  const targetId = meta.shortcutDetails?.targetId;
  if (targetId === undefined) {
    return { ok: false, error: "This shortcut's target is not available." };
  }
  return {
    ok: true,
    value: { meta, id: targetId, mimeType: meta.shortcutDetails?.targetMimeType, isShortcut: true },
  };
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

/** The whole Doc when it fits on one page, else its outline and the first tab's first page. */
function readWholeOrOutline(doc: DocRef, tabs: readonly RenderedTab[]): ToolResult {
  const whole = renderWholeDoc(tabs);
  if (whole.length <= PAGE_CHARS) return textResult({ ...doc, markdown: whole });
  const first = tabs[0];
  const page = pageOf(first?.markdown ?? "", 0);
  if (!page.ok) return errorResult(page.error);
  const { outline, note: outlineNote } = buildOutline(tabs);
  const { text: markdown, nextOffset, totalChars } = page.value;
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
  return textResult({
    ...doc,
    part: { tab: part.tab.path, ...(part.section && { section: part.section.text }) },
    markdown: page.value.text,
    ...pageFields(page.value),
  });
}

/** The first tab as a part, or an empty part when the Doc has no tabs. */
function firstTabPart(tabs: readonly RenderedTab[]): PartInput {
  const first = tabs[0];
  return { markdown: first?.markdown ?? "", tab: { path: first?.path ?? "" } };
}

interface DocArgs {
  file: string;
  tab?: string;
  section?: string;
  offset?: number;
}

/** Read a Google Doc as Markdown: whole, by outline, or by part. */
async function readDoc(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  doc: DocRef,
  docId: string,
  args: DocArgs,
): Promise<ToolResult> {
  const fetched = await fetchDocumentTabs(sdk, ctx, docId);
  if (!fetched.ok) return errorResult(fetched.error);
  const tabs = renderTabs(fetched.value);
  const tab = args.tab ?? parseDocTab(args.file) ?? undefined;
  if (tab === undefined && args.section === undefined) {
    if (args.offset === undefined) return readWholeOrOutline(doc, tabs);
    return readPart(doc, firstTabPart(tabs), args.offset);
  }
  const selected = selectPart(tabs, { tab, section: args.section });
  if (!selected.ok) return errorResult(selected.error);
  return readPart(doc, selected.value, args.offset ?? 0);
}

function tooLargeError(name: string, link: string | undefined): string {
  const share = link === undefined ? "Share the link instead." : `Share the link instead: ${link}`;
  return `${name} is larger than 25 MB, too large to open. ${share}`;
}

/** The `read_drive_file` tool: read one of the requester's Drive files by its type. */
export function createReadDriveFileTool(sdk: Pick<ClackSdk, "connections" | "files">) {
  return tool(
    "read_drive_file",
    "Read one of the requester's Google Drive files, by link or file id. A Google Doc comes back as Markdown: call it with only `file` first: a short Doc comes back whole; a longer one returns an outline (tabs and headings with their sizes) and its first page. Then read a part with `tab` (a tab's title, path or id; a link's tab is used by default) and/or `section` (a heading, read with its subheadings), and continue a part longer than one page (50,000 characters) with `offset` set to the returned `nextOffset`, repeating the same `tab` and `section`. A Slides deck is read as a PDF, and a PDF, image or text file is opened as a file (a PDF comes back as a path to read with Read). Other types, and files over 25 MB, return their link instead. Outside a DM, quote only what answers the question: the conversation's other members see the answer. A file read here stays re-readable by later turns in this thread, through the same person's access.",
    {
      file: z.string().min(1).describe("A Google Docs, Slides or Drive file link, or a file id."),
      tab: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Docs only: a tab's title, path (Parent / Child) or id. Defaults to the link's tab.",
        ),
      section: z
        .string()
        .min(1)
        .optional()
        .describe("Docs only: a heading; its content and subheadings are read."),
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "Docs only: character position within the selected part, from a previous nextOffset.",
        ),
    },
    async (args, ctx) => {
      const inputId = parseDriveFileId(args.file);
      if (!inputId) {
        return errorResult(
          "Give a Google Docs, Slides or Drive file link (docs.google.com/document/d/…, docs.google.com/presentation/d/…, drive.google.com/file/d/…) or a file id.",
        );
      }
      const fetched = await fetchMetadata(sdk, ctx, inputId);
      if (!fetched.ok) return errorResult(fetched.error);
      const resolved = resolveShortcut(inputId, fetched.value);
      if (!resolved.ok) return errorResult(resolved.error);
      const reading = readingOf(resolved.value.mimeType);

      if (reading === "doc") {
        const doc: DocRef = { id: inputId, name: fetched.value.name };
        return readDoc(sdk, ctx, doc, resolved.value.id, args);
      }
      if (args.tab !== undefined || args.section !== undefined || args.offset !== undefined) {
        return errorResult("tab, section and offset apply to Google Docs only.");
      }

      let meta = resolved.value.meta;
      if (resolved.value.isShortcut) {
        const target = await fetchMetadata(sdk, ctx, resolved.value.id);
        if (!target.ok) return errorResult(target.error);
        meta = { ...target.value, name: target.value.name ?? meta.name };
      }
      const id = resolved.value.id;
      const mimeType = resolved.value.mimeType;
      const { name, webViewLink: link } = meta;
      const type = describeMimeType(mimeType);
      const size = meta.size === undefined ? undefined : Number(meta.size);
      const version = meta.md5Checksum ?? meta.modifiedTime;

      if (reading === "none" || mimeType === undefined) {
        return textResult({
          id,
          name,
          type,
          link,
          note: "This file type cannot be read. Share the link instead.",
        });
      }
      if (size !== undefined && size > MAX_DRIVE_DOWNLOAD_BYTES) {
        return textResult({ id, name, type, size, link, note: TOO_LARGE_NOTE });
      }

      const slides = reading === "slides";
      const displayName = name ?? id;
      const url = slides
        ? `${DRIVE_FILES_URL}/${encodeURIComponent(id)}/export?mimeType=application/pdf`
        : `${DRIVE_FILES_URL}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
      const load = async (): Promise<
        { ok: true; bytes: Buffer } | { ok: false; error: string }
      > => {
        const res = await sdk.connections.fetchBytes(ctx, GOOGLE_PROVIDER_KEY, url);
        if (!res.ok) {
          if (res.error.includes("larger than")) {
            return { ok: false, error: tooLargeError(displayName, link) };
          }
          return { ok: false, error: res.error };
        }
        if (
          slides &&
          res.status === 403 &&
          res.body.toString("utf8").includes("exportSizeLimitExceeded")
        ) {
          return { ok: false, error: tooLargeError(displayName, link) };
        }
        if (res.status === 403 || res.status === 404)
          return { ok: false, error: NO_ACCESS_MESSAGE };
        if (res.status < 200 || res.status >= 300) {
          return { ok: false, error: googleStatusError(res.status) };
        }
        return { ok: true, bytes: res.body };
      };
      return sdk.files.open(ctx, {
        name: displayName,
        mimeType: slides ? "application/pdf" : mimeType,
        sourceId: id,
        ...(version && { version }),
        ...(size !== undefined && { size }),
        load,
      });
    },
  );
}
