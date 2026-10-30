import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import {
  imageAndTextResult,
  MAX_QUERY_LENGTH,
  sourceErrorResult,
  validateQuery,
} from "../../plugins-sdk/sdk.js";
import {
  fetchImages,
  fetchImageBytes,
  rankImages,
  cdnUrl,
  resolveImageSize,
  TMDB_WIDTHS,
  type SourceError,
  type TmdbDeps,
  type TmdbImageType,
  type TmdbSearchFilters,
} from "./tmdb.js";

/** Bounds the `/images` round-trips per lookup — beyond the top 3 the query is too obscure. */
export const IMAGES_FETCH_BUDGET = 3;

/** Highest `index` a caller may ask for: the ranking past the top few is noise. */
export const MAX_IMAGE_INDEX = 5;

const MIN_YEAR = 1870;
const MAX_YEAR = 2100;
const TRAILING_YEAR = /^(.*\S)\s+\(?(\d{4})\)?$/;

/**
 * Split a trailing year off the query ("Dune 2021", "Dune (2021)") when no explicit `year` was
 * given: TMDB matches the query against titles only, so a year left in it finds nothing.
 */
export function splitTrailingYear(
  query: string,
  year: number | undefined,
): { query: string; filters: TmdbSearchFilters } {
  if (year !== undefined) return { query, filters: { year } };
  const match = TRAILING_YEAR.exec(query.trim());
  const parsed = match ? Number(match[2]) : NaN;
  if (!match || parsed < MIN_YEAR || parsed > MAX_YEAR) return { query, filters: {} };
  return { query: match[1], filters: { year: parsed } };
}

export const KEY_MISSING_MESSAGE =
  "TMDB read token not configured. Set TMDB_READ_TOKEN in the plugin's secrets file (`<secure>/plugins/tmdb-image-search/.env`) " +
  "(v4 read access token from themoviedb.org → Settings → API) and restart.";

/** The fields the image flow reads off a movie or TV search result. */
export interface BackdropCandidate {
  id: number;
  backdrop_path?: string | null;
}

export interface BackdropToolDeps<T extends BackdropCandidate> {
  loadToken: () => string | null;
  search: (
    query: string,
    token: string,
    deps?: TmdbDeps,
    filters?: TmdbSearchFilters,
  ) => Promise<{ ok: true; results: T[] } | SourceError>;
  fetchImages: typeof fetchImages;
  fetchImageBytes: typeof fetchImageBytes;
  tmdbDeps?: TmdbDeps;
}

export interface BackdropToolConfig<T extends BackdropCandidate> {
  toolName: string;
  description: string;
  titleSchemaDescription: string;
  yearSchemaDescription: string;
  kind: "movie" | "tv";
  subjectIdPrefix: "tmdb:m-" | "tmdb:tv-";
  titleOf: (result: T) => string | undefined;
}

/**
 * The `index`-th best image of a candidate, or why there is none. A still falls back to the
 * search result's own `backdrop_path` (language-agnostic in the search payload) when `/images`
 * lists none, and only for the best one.
 */
function pickImage(
  images: { file_path: string }[],
  type: TmdbImageType,
  index: number,
  searchBackdropPath: string | null,
): { filePath: string } | { none: true } | { tooFew: number } {
  if (images.length === 0) {
    return type === "still" && index === 1 && searchBackdropPath
      ? { filePath: searchBackdropPath }
      : { none: true };
  }
  if (index > images.length) return { tooFew: images.length };
  return { filePath: images[index - 1].file_path };
}

/**
 * Build a `find_movie` / `find_tv` MCP tool: search → `/images` of the requested type → the
 * `index`-th best by votes → CDN download. A still is never replaced by a poster: no textless
 * backdrop means `notFound`, so trivia re-rolls instead of leaking the title.
 */
export function createBackdropTool<T extends BackdropCandidate>(
  config: BackdropToolConfig<T>,
  deps: BackdropToolDeps<T>,
) {
  return tool(
    config.toolName,
    config.description,
    {
      title: z.string().describe(config.titleSchemaDescription),
      year: z
        .number()
        .int()
        .min(MIN_YEAR)
        .max(MAX_YEAR)
        .optional()
        .describe(config.yearSchemaDescription),
      type: z
        .enum(["still", "poster", "logo"])
        .default("still")
        .describe(
          "'still' (default): a textless scene still that never shows the title, safe for " +
            "guess-the-title questions. 'poster' or 'logo': the official poster or title logo, " +
            "which show the title.",
        ),
      index: z
        .number()
        .int()
        .min(1)
        .max(MAX_IMAGE_INDEX)
        .default(1)
        .describe(
          `Which image, best-voted first (1–${MAX_IMAGE_INDEX}). Ask for 2, 3, … to get a different ` +
            "image of the same title.",
        ),
      width: z
        .literal(TMDB_WIDTHS)
        .optional()
        .describe(
          "Image width in pixels; omit for the type's default (still w780, poster w780, logo " +
            "w500). Allowed widths per type: still 300, 780, 1280; poster 92, 154, 185, 342, 500, " +
            "780; logo 92, 154, 185, 300, 500. Any other width is refused.",
        ),
    },
    async (args) => {
      const token = deps.loadToken();
      if (!token) {
        return sourceErrorResult({ kind: "keyMissing", message: KEY_MISSING_MESSAGE });
      }

      const validated = validateQuery(args.title, MAX_QUERY_LENGTH, "title");
      if (!validated.ok) return sourceErrorResult(validated.error);

      const size = resolveImageSize(args.type, args.width);
      if (!("ok" in size)) return sourceErrorResult(size);

      const split = splitTrailingYear(args.title, args.year);
      let query = split.query;
      let searchResult = await deps.search(query, token, deps.tmdbDeps, split.filters);
      // A title can end in a number ("Blade Runner 2049"): retry it whole when the split finds nothing.
      if (query !== args.title && "ok" in searchResult && searchResult.results.length === 0) {
        query = args.title;
        searchResult = await deps.search(query, token, deps.tmdbDeps, {});
      }
      if (!("ok" in searchResult)) return sourceErrorResult(searchResult);
      if (searchResult.results.length === 0) {
        return sourceErrorResult({ kind: "notFound", message: "TMDB returned zero results" });
      }

      let chosen: { result: T; filePath: string } | undefined;
      for (const candidate of searchResult.results.slice(0, IMAGES_FETCH_BUDGET)) {
        const imagesResult = await deps.fetchImages(
          config.kind,
          candidate.id,
          args.type,
          token,
          deps.tmdbDeps,
        );
        if (!("ok" in imagesResult)) return sourceErrorResult(imagesResult);
        const picked = pickImage(
          rankImages(imagesResult.images),
          args.type,
          args.index,
          candidate.backdrop_path ?? null,
        );
        if ("tooFew" in picked) {
          const title = config.titleOf(candidate) ?? query;
          return sourceErrorResult({
            kind: "notFound",
            message:
              `"${title}" has only ${picked.tooFew} ${args.type} image(s); ` +
              `ask for index ${picked.tooFew} or lower`,
          });
        }
        if ("filePath" in picked) {
          chosen = { result: candidate, filePath: picked.filePath };
          break;
        }
      }
      if (!chosen) {
        return sourceErrorResult({
          kind: "notFound",
          message:
            args.type === "still"
              ? `no textless still among the top ${IMAGES_FETCH_BUDGET} results — never falling back to a poster`
              : `no ${args.type} among the top ${IMAGES_FETCH_BUDGET} results`,
        });
      }

      const imageUrl = cdnUrl(size.size, chosen.filePath);
      const bytesResult = await deps.fetchImageBytes(imageUrl, token, deps.tmdbDeps);
      if (!("ok" in bytesResult)) return sourceErrorResult(bytesResult);

      return imageAndTextResult(bytesResult.data, bytesResult.mimeType, {
        source: "tmdb",
        subjectId: `${config.subjectIdPrefix}${chosen.result.id}`,
        title: config.titleOf(chosen.result) ?? query,
        imageUrl,
        license: "CC BY-NC 4.0",
        attribution: "Data and images via TMDB (themoviedb.org)",
        format: "data",
      });
    },
  );
}
