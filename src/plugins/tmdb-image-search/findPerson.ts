import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import {
  imageAndTextResult,
  sourceErrorResult,
  validateQuery,
  type ClackSdkSecrets,
} from "../../plugins-sdk/sdk.js";
import { KEY_MISSING_MESSAGE } from "./backdropTool.js";
import {
  loadTmdbReadToken,
  searchPerson,
  fetchImageBytes,
  cdnUrl,
  resolveImageSize,
  TMDB_WIDTHS,
  type TmdbDeps,
} from "./tmdb.js";

/** Results considered before giving up — past the top 10 the match is too weak. */
const MAX_RESULTS_CONSIDERED = 10;

/** TMDB's `known_for_department` values. */
const DEPARTMENTS = [
  "Acting",
  "Directing",
  "Writing",
  "Production",
  "Camera",
  "Editing",
  "Sound",
  "Art",
  "Visual Effects",
  "Costume & Make-Up",
  "Lighting",
  "Crew",
] as const;

const DESCRIPTION =
  "TMDB person image search. Best for the Actors category (also actresses, filmmakers, crew). " +
  "Returns a profile headshot inline for you to inspect, plus name/license/attribution " +
  "metadata. Pass the person's full name as `query`, and `knownFor` (e.g. 'Directing') to skip " +
  "namesakes who work in another field.";

export interface FindPersonDeps {
  loadToken: () => string | null;
  search: typeof searchPerson;
  fetchImageBytes: typeof fetchImageBytes;
  tmdbDeps?: TmdbDeps;
}

export function defaultFindPersonDeps(getSecret: ClackSdkSecrets["get"]): FindPersonDeps {
  return {
    loadToken: () => loadTmdbReadToken(getSecret),
    search: searchPerson,
    fetchImageBytes,
  };
}

export function createFindPersonTool(deps: FindPersonDeps) {
  return tool(
    "find_person",
    DESCRIPTION,
    {
      query: z.string().describe("The person's full name, e.g. 'Brad Pitt'."),
      knownFor: z
        .enum(DEPARTMENTS)
        .optional()
        .describe("Keep only people TMDB lists as mainly known for this department."),
      width: z
        .literal(TMDB_WIDTHS)
        .optional()
        .describe(
          "Headshot width in pixels. A headshot accepts only 185; omit for the default (h632, " +
            "632 pixels tall).",
        ),
    },
    async (args) => {
      const token = deps.loadToken();
      if (!token) {
        return sourceErrorResult({ kind: "keyMissing", message: KEY_MISSING_MESSAGE });
      }

      const validated = validateQuery(args.query);
      if (!validated.ok) return sourceErrorResult(validated.error);

      const size = resolveImageSize("profile", args.width);
      if (!("ok" in size)) return sourceErrorResult(size);

      const searchResult = await deps.search(args.query, token, deps.tmdbDeps);
      if (!("ok" in searchResult)) return sourceErrorResult(searchResult);

      // A headshot has no spoiler problem, so no /images hop — the search result's
      // profile_path is already the canonical image. Skip results without one.
      const matched = searchResult.results
        .slice(0, MAX_RESULTS_CONSIDERED)
        .filter((result) => !args.knownFor || result.known_for_department === args.knownFor)
        .find((result) => result.profile_path);
      if (!matched?.profile_path) {
        const field = args.knownFor ? ` known for ${args.knownFor}` : "";
        return sourceErrorResult({
          kind: "notFound",
          message: `no result${field} with a profile image in the top ${MAX_RESULTS_CONSIDERED}`,
        });
      }

      const imageUrl = cdnUrl(size.size, matched.profile_path);
      const bytesResult = await deps.fetchImageBytes(imageUrl, token, deps.tmdbDeps);
      if (!("ok" in bytesResult)) return sourceErrorResult(bytesResult);

      return imageAndTextResult(bytesResult.data, bytesResult.mimeType, {
        source: "tmdb",
        subjectId: `tmdb:p-${matched.id}`,
        title: matched.name ?? args.query,
        imageUrl,
        license: "CC BY-NC 4.0",
        attribution: "Data and images via TMDB (themoviedb.org)",
        format: "data",
      });
    },
  );
}
