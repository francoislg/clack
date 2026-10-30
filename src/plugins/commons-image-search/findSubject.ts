import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import {
  imageAndTextResult,
  MAX_QUERY_LENGTH,
  sourceErrorResult,
  validateQuery,
} from "../../plugins-sdk/sdk.js";
import {
  fetchPageSummary,
  fetchImageInfo,
  fetchImageBytes,
  sourceFilenameFromThumbUrl,
  THUMB_STEPS,
  withThumbStep,
  type WikimediaDeps,
} from "./wikimedia.js";

const DESCRIPTION =
  "Wikipedia/Wikimedia Commons image search. Best for: flags, country symbols, world leaders, " +
  "historical figures, landmarks, paintings, sculptures, currencies, animals (when the species " +
  "has a Wikipedia article). Returns the article's canonical thumbnail image (inline, for you to " +
  "inspect) plus license/attribution metadata. Pass the subject's exact English Wikipedia " +
  "article title as `wikipedia_title` (e.g. 'Eiffel Tower', not 'Eiffel Tower Paris'): it opens " +
  "that one article, it does not search.";

export interface FindSubjectDeps {
  fetchPageSummary: typeof fetchPageSummary;
  fetchImageInfo: typeof fetchImageInfo;
  fetchImageBytes: typeof fetchImageBytes;
  wikimediaDeps?: WikimediaDeps;
}

export const defaultFindSubjectDeps: FindSubjectDeps = {
  fetchPageSummary,
  fetchImageInfo,
  fetchImageBytes,
};

function slugFromTitle(title: string): string {
  return encodeURIComponent(title.replace(/ /g, "_"));
}

export function createFindSubjectTool(deps: FindSubjectDeps = defaultFindSubjectDeps) {
  return tool(
    "find_subject",
    DESCRIPTION,
    {
      wikipedia_title: z
        .string()
        .describe("Exact English Wikipedia article title of the subject, e.g. 'Eiffel Tower'."),
      width: z
        .literal(THUMB_STEPS)
        .optional()
        .describe(
          "Thumbnail width in pixels: 120, 250, 330, 500, 960 or 1280 (Wikimedia's thumbnail steps). Omit for the article's default thumbnail (usually 330).",
        ),
    },
    async (args) => {
      const validated = validateQuery(args.wikipedia_title, MAX_QUERY_LENGTH, "wikipedia_title");
      if (!validated.ok) return sourceErrorResult(validated.error);

      const summaryResult = await deps.fetchPageSummary(args.wikipedia_title, deps.wikimediaDeps);
      if (!("ok" in summaryResult)) return sourceErrorResult(summaryResult);
      const summary = summaryResult.summary;

      const thumbnailUrl = summary.thumbnail?.source;
      if (!thumbnailUrl) {
        return sourceErrorResult({
          kind: "unknown",
          message: "page summary has no thumbnail.source",
        });
      }
      if (thumbnailUrl.toLowerCase().endsWith(".svg")) {
        return sourceErrorResult({
          kind: "unsupportedFormat",
          message: "thumbnail.source is an SVG and won't render reliably in Slack",
        });
      }

      let imageUrl = thumbnailUrl;
      if (args.width !== undefined) {
        const resized = withThumbStep(thumbnailUrl, args.width);
        if (resized === null) {
          return sourceErrorResult({
            kind: "notFound",
            message:
              "this image has no thumbnail width step, so it cannot be resized; retry without width",
          });
        }
        imageUrl = resized;
      }

      // Download the thumbnail bytes — required, since the image block is data-mode.
      const bytesResult = await deps.fetchImageBytes(imageUrl, deps.wikimediaDeps);
      if (!("ok" in bytesResult)) return sourceErrorResult(bytesResult);

      // License/attribution is best-effort: an imageinfo failure degrades to defaults rather than
      // failing the whole lookup (design.md Decision 4).
      let license = "unknown";
      let attribution = "via Wikimedia Commons";
      const filename = sourceFilenameFromThumbUrl(imageUrl);
      const infoResult = await deps.fetchImageInfo(filename, deps.wikimediaDeps);
      if ("ok" in infoResult) {
        license = infoResult.license;
        attribution = infoResult.attribution;
      }

      const subjectId = summary.wikibase_item
        ? `wikidata:${summary.wikibase_item}`
        : `wikipedia:${slugFromTitle(summary.title ?? args.wikipedia_title)}`;

      return imageAndTextResult(bytesResult.data, bytesResult.mimeType, {
        source: "commons",
        subjectId,
        title: summary.title ?? args.wikipedia_title,
        imageUrl,
        license,
        attribution,
        format: "data",
      });
    },
  );
}
