import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../plugins-sdk/sdk.js";
import { DRIVE_FILES_URL, GOOGLE_DOC_MIME_TYPE } from "../constants.js";
import { fetchGoogle, parseGoogleJson } from "./drive.js";

const DEFAULT_LIMIT = 10;

const searchResponseZod = z.object({
  files: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().optional(),
        modifiedTime: z.string().optional(),
        owners: z.array(z.object({ displayName: z.string().optional() })).optional(),
        webViewLink: z.string().optional(),
      }),
    )
    .optional(),
  nextPageToken: z.string().optional(),
});

/** Escape text for a single-quoted Drive query string literal. */
export function escapeDriveQuery(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** The `search_docs` tool: full-text search over the requester's Google Docs. */
export function createSearchDocsTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "search_docs",
    "Search the requester's Google Docs (including shared drives) by full text. Returns id, name, modifiedTime, owner and link for each match. Read one with read_doc. Outside a DM, quote only what answers the question: the conversation's other members see the answer.",
    {
      query: z.string().min(1).max(500),
      limit: z.number().int().min(1).max(20).optional().describe("Max results, 1–20 (default 10)."),
    },
    async (args, ctx) => {
      const params = new URLSearchParams({
        q: `mimeType='${GOOGLE_DOC_MIME_TYPE}' and fullText contains '${escapeDriveQuery(args.query)}' and trashed=false`,
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        corpora: "allDrives",
        pageSize: String(args.limit ?? DEFAULT_LIMIT),
        fields: "nextPageToken,files(id,name,modifiedTime,owners(displayName),webViewLink)",
      });
      const fetched = await fetchGoogle(sdk, ctx, `${DRIVE_FILES_URL}?${params.toString()}`, {
        hideMissing: false,
      });
      if (!fetched.ok) return errorResult(fetched.error);
      const parsed = parseGoogleJson(fetched.value, searchResponseZod);
      if (!parsed.ok) return errorResult(parsed.error);

      const docs = (parsed.value.files ?? []).map((f) => ({
        id: f.id,
        name: f.name,
        modifiedTime: f.modifiedTime,
        owner: f.owners?.[0]?.displayName ?? null,
        link: f.webViewLink,
      }));
      return textResult({
        docs,
        ...(docs.length === 0 && { note: "No Google Docs matched this query." }),
        ...(parsed.value.nextPageToken && {
          note: "More Google Docs match this query; narrow it to see others.",
        }),
      });
    },
  );
}
