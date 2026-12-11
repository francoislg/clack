import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../plugins-sdk/sdk.js";
import { DRIVE_FILES_URL, GOOGLE_SHORTCUT_MIME_TYPE } from "../constants.js";
import { readGoogleJson } from "../googleApi.js";
import { DRIVE_FILE_TYPES, classifyMimeType, readingOf } from "./driveFileTypes.js";
import { DRIVE_ORDER_BY, buildDriveQuery } from "./driveQuery.js";

const DEFAULT_LIMIT = 10;

const SEARCH_FIELDS =
  "nextPageToken,files(id,name,mimeType,modifiedTime,owners(displayName),webViewLink,shortcutDetails(targetId,targetMimeType))";

const searchResponseZod = z.object({
  files: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().optional(),
        mimeType: z.string().optional(),
        modifiedTime: z.string().optional(),
        owners: z.array(z.object({ displayName: z.string().optional() })).optional(),
        webViewLink: z.string().optional(),
        shortcutDetails: z
          .object({
            targetId: z.string().optional(),
            targetMimeType: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  nextPageToken: z.string().optional(),
});

type DriveFile = NonNullable<z.infer<typeof searchResponseZod>["files"]>[number];

function mapFile(f: DriveFile) {
  const owner = f.owners?.[0]?.displayName ?? null;
  const link = f.webViewLink;
  const targetId = f.shortcutDetails?.targetId;
  if (f.mimeType === GOOGLE_SHORTCUT_MIME_TYPE && targetId) {
    const targetMimeType = f.shortcutDetails?.targetMimeType;
    const type = classifyMimeType(targetMimeType);
    return {
      id: targetId,
      name: f.name,
      type,
      mimeType: targetMimeType,
      link,
      readable: readingOf(targetMimeType) !== "none",
      shortcut: true,
    };
  }
  const type = classifyMimeType(f.mimeType);
  return {
    id: f.id,
    name: f.name,
    type,
    mimeType: f.mimeType,
    modifiedTime: f.modifiedTime,
    owner,
    link,
    readable: readingOf(f.mimeType) !== "none",
  };
}

const dateArg = (what: string) =>
  z
    .string()
    .max(40)
    .optional()
    .describe(`${what}: RFC 3339 with an offset, or YYYY-MM-DD (midnight UTC).`);

/** The `search_drive` tool: search over the requester's Google Drive. */
export function createSearchDriveTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "search_drive",
    "Search the requester's Google Drive (My Drive and shared drives): every file type unless `type` narrows it. Filters: query (full text, or titles by prefix with titleOnly), type, modifiedAfter/modifiedBefore, createdAfter/createdBefore, viewedAfter (RFC 3339 with an offset, or YYYY-MM-DD read as midnight UTC: pass an offset when the boundary matters), owner (\"me\" or an email), sharedWithMe, starred, folderId (direct children of a folder). orderBy sorts a search without a query (default: most recently modified); a search with a query is in relevance order. Each result has type, readable and link: only readable results (Google Docs, Slides, PDFs, images and text files) can be opened with read_drive_file; share the link for the others. A shortcut (shortcut: true) carries its target's id and type but no modifiedTime or owner; a type filter leaves shortcuts out, and date filters and sort use the shortcut's own dates. Outside a DM, quote only what answers the question: the conversation's other members see the answer.",
    {
      query: z.string().min(1).max(500).optional().describe("Text to search for."),
      titleOnly: z
        .boolean()
        .optional()
        .describe("Match the query against titles (by prefix) instead of full text."),
      type: z
        .array(z.enum(DRIVE_FILE_TYPES))
        .min(1)
        .max(7)
        .optional()
        .describe("Only these file types (shortcuts are left out when set)."),
      modifiedAfter: dateArg("Modified at or after"),
      modifiedBefore: dateArg("Modified before"),
      createdAfter: dateArg("Created at or after"),
      createdBefore: dateArg("Created before"),
      viewedAfter: dateArg("Viewed by the requester at or after"),
      owner: z.string().max(320).optional().describe('"me" or an owner\'s email.'),
      sharedWithMe: z.boolean().optional().describe("Only files shared with the requester."),
      starred: z.boolean().optional().describe("Only files the requester starred."),
      folderId: z.string().max(200).optional().describe("Only direct children of this folder."),
      orderBy: z
        .enum(DRIVE_ORDER_BY)
        .optional()
        .describe("Sort order for a search without a query (default: modified)."),
      limit: z.number().int().min(1).max(20).optional().describe("Max results, 1–20 (default 10)."),
    },
    async (args, ctx) => {
      const built = buildDriveQuery(args);
      if (!built.ok) return errorResult(built.error);
      const params = new URLSearchParams({
        q: built.value.q,
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        corpora: "allDrives",
        pageSize: String(args.limit ?? DEFAULT_LIMIT),
        fields: SEARCH_FIELDS,
      });
      if (built.value.orderBy !== undefined) params.set("orderBy", built.value.orderBy);
      const parsed = await readGoogleJson(
        sdk,
        ctx,
        `${DRIVE_FILES_URL}?${params.toString()}`,
        searchResponseZod,
        { hideMissing: false },
      );
      if (!parsed.ok) return errorResult(parsed.error);

      const files = (parsed.value.files ?? []).map(mapFile);
      const notes = [...built.value.notes];
      if (files.length === 0) notes.push("Nothing matched this search.");
      if (parsed.value.nextPageToken) {
        notes.push("More files match this search; narrow it to see others.");
      }
      return textResult({ files, ...(notes.length > 0 && { notes }) });
    },
  );
}
