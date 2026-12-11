/**
 * Hands a downloaded file to Claude by type, saved in the downloads folder of the scope that
 * fetched it (the shared session folder or a user's private folder), reusing a saved copy of the
 * same version.
 */
import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { getDownloadsDir } from "../config.js";
import { errorMessage } from "../errors.js";
import { fileExists } from "../fs.js";
import { logger } from "../logger.js";
import { errorResult } from "../plugins-sdk/toolResults.js";
import { classifyMimeType } from "../slack/fileExtractor.js";
import { formatFileSize } from "../slack/slackFileBase.js";
import { createFile } from "./files.js";
import { loadLedger, updateLedger, type FileLedgerEntry } from "./ledger.js";
import { pdfPageCount } from "./pdfInfo.js";
import {
  PDF_RANGE_MAX_PAGES,
  PDF_WHOLE_READ_MAX_PAGES,
  recordPdfPageCount,
} from "./pdfPageCounts.js";
import { isSafeSegment, privateOwner } from "./roots.js";

/** Where an opened file is saved: the shared session folder or a user's private folder. */
export type OpenFileScope =
  | { kind: "shared"; sessionId: string }
  | { kind: "private"; userId: string; sessionId: string };

/** Outcome of fetching a file's bytes from its source. */
export type FileLoadResult = { ok: true; bytes: Buffer } | { ok: false; error: string };

/** A file to open: its identity at the source, how to fetch it, and where to save it. */
export interface OpenFileInput {
  /** Display name (original file name). */
  name: string;
  mimeType: string;
  /** Id at the source (Slack file id, Drive file id). */
  sourceId: string;
  /** Source version marker; absent means sourceId alone identifies the content. */
  version?: string;
  /** Known size in bytes, for metadata-only results. */
  size?: number;
  load: () => Promise<FileLoadResult>;
  scope: OpenFileScope;
}

/** MCP tool result handed to Claude for an opened file. */
export type OpenFileResult = {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: true;
};

/** Collaborators of `openFile`. */
export interface OpenFileDeps {
  createFile: (opts: {
    root: "downloads";
    owner: string;
    name: string;
    data: Buffer;
    meta: { sourceId: string; version?: string };
  }) => Promise<string>;
  loadLedger: () => Promise<FileLedgerEntry[]>;
  updateLedger: (mutate: (entries: FileLedgerEntry[]) => FileLedgerEntry[]) => Promise<void>;
  downloadsDir: () => string;
  exists: (path: string) => Promise<boolean>;
  readFile: (path: string) => Promise<Buffer>;
  pdfPageCount: (path: string) => Promise<number | undefined>;
}

/** Production collaborators of `openFile`. */
export const defaultOpenFileDeps: OpenFileDeps = {
  createFile: (opts) => createFile(opts),
  loadLedger,
  updateLedger,
  downloadsDir: () => getDownloadsDir(),
  exists: (path) => fileExists(path),
  readFile: (path) => readFile(path),
  pdfPageCount: (path) => pdfPageCount(path),
};

type Tier = "image" | "pdf" | "text" | "unsupported";

const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function tierOf(mimeType: string): Tier {
  return IMAGE_MIME_TYPES.has(mimeType) ? "image" : classifyMimeType(mimeType);
}

function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case "image/png":
      return ".png";
    case "image/jpeg":
      return ".jpg";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
    case "application/pdf":
      return ".pdf";
    case "application/json":
      return ".json";
    case "text/plain":
      return ".txt";
    case "text/csv":
      return ".csv";
    case "text/html":
      return ".html";
    case "text/markdown":
      return ".md";
    default:
      return extname(mimeType) || ".bin";
  }
}

function sourceFileName(input: OpenFileInput): string {
  return `${input.sourceId.replace(/[^A-Za-z0-9._-]/g, "_")}${extensionForMime(input.mimeType)}`;
}

function savedFileName(input: OpenFileInput): string {
  if (input.scope.kind === "private") return sourceFileName(input);
  const base = input.name.split(/[\\/]/).pop() ?? "";
  return isSafeSegment(base) ? base : sourceFileName(input);
}

function sizeLine(size: number | undefined): string {
  return `Size: ${size === undefined ? "unknown" : formatFileSize(size)}`;
}

function unsupportedResult(input: OpenFileInput): OpenFileResult {
  const text = [
    `File: ${input.name}`,
    `Type: ${input.mimeType}`,
    sizeLine(input.size),
    "",
    "This format cannot be opened. Tell the user you cannot read this file type and say what would work instead",
    "(for example the text pasted inline, or a PDF export). Do not infer or describe its contents from the filename.",
  ].join("\n");
  return { content: [{ type: "text", text }] };
}

function pdfResult(
  input: OpenFileInput,
  absPath: string,
  size: number | undefined,
  pageCount: number | undefined,
): OpenFileResult {
  const readHint =
    pageCount !== undefined && pageCount > PDF_WHOLE_READ_MAX_PAGES
      ? `It has ${pageCount} pages: read it in page ranges of at most ${PDF_RANGE_MAX_PAGES} pages with \`pages\` (e.g. "1-${PDF_RANGE_MAX_PAGES}"); a whole read is refused above ${PDF_WHOLE_READ_MAX_PAGES} pages.`
      : `For a long document pass \`pages\` (e.g. "1-5"); one Read covers at most ${PDF_RANGE_MAX_PAGES} pages.`;
  const text = [
    `File: ${input.name}`,
    `Type: ${input.mimeType}`,
    sizeLine(size),
    `Pages: ${pageCount ?? "unknown"}`,
    `Path: ${absPath}`,
    "",
    "The file is downloaded but NOT yet in context. Call the Read tool on the path above to view it.",
    readHint,
  ].join("\n");
  return { content: [{ type: "text", text }] };
}

async function findSavedCopy(
  input: OpenFileInput,
  owner: string,
  deps: OpenFileDeps,
): Promise<{ entry: FileLedgerEntry; absPath: string } | undefined> {
  const candidates = (await deps.loadLedger())
    .filter(
      (e) =>
        e.root === "downloads" &&
        e.owner === owner &&
        e.sourceId === input.sourceId &&
        (e.version ?? "") === (input.version ?? ""),
    )
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  for (const entry of candidates) {
    const absPath = join(deps.downloadsDir(), entry.path);
    if (await deps.exists(absPath)) return { entry, absPath };
  }
  return undefined;
}

/** Counts a saved PDF's pages and records the count on its ledger entry; a failed write is logged. */
async function countAndRecordPages(
  absPath: string,
  relPath: string,
  deps: OpenFileDeps,
): Promise<number | undefined> {
  const count = await deps.pdfPageCount(absPath);
  if (count === undefined) return undefined;
  try {
    await deps.updateLedger((entries) =>
      entries.map((e) =>
        e.root === "downloads" && e.path === relPath ? { ...e, pageCount: count } : e,
      ),
    );
  } catch (error) {
    logger.warn(
      `[managedFiles] Could not record the page count of ${absPath}: ${errorMessage(error)}`,
    );
  }
  return count;
}

/** Opens a file for Claude: an image block, the decoded text, a PDF path to Read, or metadata. */
export async function openFile(
  input: OpenFileInput,
  deps: OpenFileDeps = defaultOpenFileDeps,
): Promise<OpenFileResult> {
  const tier = tierOf(input.mimeType);
  if (tier === "unsupported") return unsupportedResult(input);

  const { scope } = input;
  const owner =
    scope.kind === "shared" ? scope.sessionId : privateOwner(scope.userId, scope.sessionId);

  let absPath: string;
  let bytes: Buffer | undefined;
  let pageCount: number | undefined;

  const saved = await findSavedCopy(input, owner, deps);
  if (saved) {
    absPath = saved.absPath;
    pageCount = saved.entry.pageCount;
    if (tier === "pdf" && pageCount === undefined) {
      pageCount = await countAndRecordPages(absPath, saved.entry.path, deps);
    }
    if (tier !== "pdf") bytes = await deps.readFile(absPath);
  } else {
    const loaded = await input.load();
    if (!loaded.ok) return errorResult(loaded.error);
    bytes = loaded.bytes;
    absPath = await deps.createFile({
      root: "downloads",
      owner,
      name: savedFileName(input),
      data: bytes,
      meta: {
        sourceId: input.sourceId,
        ...(input.version !== undefined && { version: input.version }),
      },
    });
    if (tier === "pdf") {
      pageCount = await countAndRecordPages(absPath, `${owner}/${basename(absPath)}`, deps);
    }
  }

  if (tier === "pdf") {
    if (pageCount !== undefined) recordPdfPageCount(absPath, pageCount);
    return pdfResult(input, absPath, bytes?.length ?? input.size, pageCount);
  }

  const data = bytes ?? Buffer.alloc(0);
  if (tier === "image") {
    return {
      content: [{ type: "image", data: data.toString("base64"), mimeType: input.mimeType }],
    };
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(data);
  return { content: [{ type: "text", text: `File: ${input.name}\n\n${text}` }] };
}
