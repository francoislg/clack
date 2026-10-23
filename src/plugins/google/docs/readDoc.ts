import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../plugins-sdk/sdk.js";
import { DRIVE_FILES_URL, GOOGLE_DOC_MIME_TYPE } from "../constants.js";
import { fetchDrive, parseDriveJson, type DriveResult } from "./drive.js";

/** Longest Markdown body returned before truncation. */
export const MAX_DOC_CHARS = 100_000;

/** Matches a Google Docs link; group 1 is the file id. */
export const GOOGLE_DOC_URL_PATTERN =
  /https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/;

const BARE_ID_PATTERN = /^[A-Za-z0-9_-]{10,}$/;

const metadataZod = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  mimeType: z.string().optional(),
});

/** Extract a Drive file id from a Docs link or a bare id; null when neither. */
export function parseDocId(doc: string): string | null {
  const trimmed = doc.trim();
  const match = GOOGLE_DOC_URL_PATTERN.exec(trimmed);
  if (match) return match[1] ?? null;
  return BARE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

/** Fetch a file's metadata and confirm it is a Google Doc. */
async function fetchDocMetadata(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  fileUrl: string,
): Promise<DriveResult<{ name: string | undefined }>> {
  const fetched = await fetchDrive(
    sdk,
    ctx,
    `${fileUrl}?fields=id,name,mimeType&supportsAllDrives=true`,
    { hideMissing: true },
  );
  if (!fetched.ok) return fetched;
  const parsed = parseDriveJson(fetched.value, metadataZod);
  if (!parsed.ok) return parsed;
  if (parsed.value.mimeType !== GOOGLE_DOC_MIME_TYPE) {
    return { ok: false, error: "Only Google Docs are supported; this file is not a Google Doc." };
  }
  return { ok: true, value: { name: parsed.value.name } };
}

/** Export a Google Doc as Markdown. */
async function fetchDocExport(
  sdk: Pick<ClackSdk, "connections">,
  ctx: unknown,
  fileUrl: string,
): Promise<DriveResult<string>> {
  return fetchDrive(sdk, ctx, `${fileUrl}/export?mimeType=text%2Fmarkdown`, {
    hideMissing: true,
  });
}

/** The `read_doc` tool: export one of the requester's Google Docs as Markdown. */
export function createReadDocTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "read_doc",
    "Read one of the requester's Google Docs as Markdown, by Docs link or file id. Long documents are truncated at 100,000 characters. Outside a DM, quote only what answers the question: the conversation's other members see the answer. A Doc read here stays re-readable by later turns in this thread, through the same person's access.",
    {
      doc: z.string().min(1).describe("A Google Docs link or file id."),
    },
    async (args, ctx) => {
      const id = parseDocId(args.doc);
      if (!id) {
        return errorResult("Give a Google Docs link (docs.google.com/document/d/…) or a file id.");
      }
      const fileUrl = `${DRIVE_FILES_URL}/${encodeURIComponent(id)}`;

      const meta = await fetchDocMetadata(sdk, ctx, fileUrl);
      if (!meta.ok) return errorResult(meta.error);
      const exported = await fetchDocExport(sdk, ctx, fileUrl);
      if (!exported.ok) return errorResult(exported.error);

      const body = exported.value;
      return textResult({
        id,
        name: meta.value.name,
        markdown: body.slice(0, MAX_DOC_CHARS),
        ...(body.length > MAX_DOC_CHARS && {
          note: `Truncated at ${MAX_DOC_CHARS} of ${body.length} characters.`,
        }),
      });
    },
  );
}
