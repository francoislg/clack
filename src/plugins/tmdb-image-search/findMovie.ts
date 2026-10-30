import { createBackdropTool, type BackdropToolDeps } from "./backdropTool.js";
import {
  loadTmdbReadToken,
  searchMovies,
  fetchImages,
  fetchImageBytes,
  type TmdbMovieResult,
} from "./tmdb.js";
import type { ClackSdkSecrets } from "../../plugins-sdk/sdk.js";

const DESCRIPTION =
  "TMDB movie image search. Best for the Movies category. Returns a textless scene still by " +
  "default (or the poster or title logo with `type`) inline for you to inspect, plus " +
  "title/license/attribution metadata. Pass the movie title alone as `title` and, to pick one " +
  "of several films sharing a title, its release year as `year` (e.g. title 'Dune', year " +
  "2021). Never put the year, director or cast in `title`. " +
  "`index` 2–5 returns a different image of the same title.";

export type FindMovieDeps = BackdropToolDeps<TmdbMovieResult>;

export function defaultFindMovieDeps(getSecret: ClackSdkSecrets["get"]): FindMovieDeps {
  return {
    loadToken: () => loadTmdbReadToken(getSecret),
    search: searchMovies,
    fetchImages,
    fetchImageBytes,
  };
}

export function createFindMovieTool(deps: FindMovieDeps) {
  return createBackdropTool<TmdbMovieResult>(
    {
      toolName: "find_movie",
      description: DESCRIPTION,
      titleSchemaDescription: "Movie title only, e.g. 'Dune'.",
      yearSchemaDescription: "Release year, e.g. 2021.",
      kind: "movie",
      subjectIdPrefix: "tmdb:m-",
      titleOf: (result) => result.title,
    },
    deps,
  );
}
