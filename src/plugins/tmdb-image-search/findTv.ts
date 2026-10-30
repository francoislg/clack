import { createBackdropTool, type BackdropToolDeps } from "./backdropTool.js";
import {
  loadTmdbReadToken,
  searchTv,
  fetchImages,
  fetchImageBytes,
  type TmdbTvResult,
} from "./tmdb.js";
import type { ClackSdkSecrets } from "../../plugins-sdk/sdk.js";

const DESCRIPTION =
  "TMDB TV image search. Best for the TV Series category (incl. animated series — anime and " +
  "cartoons are TV on TMDB). Returns a textless scene still by default (or the poster or title " +
  "logo with `type`) inline for you to inspect, plus title/license/attribution metadata. Pass " +
  "the series name alone as `title` and, to pick one of several series sharing a name, the " +
  "year it first aired as `year`. Never put the year or cast in `title`. `index` 2–5 returns a different image of the same series.";

export type FindTvDeps = BackdropToolDeps<TmdbTvResult>;

export function defaultFindTvDeps(getSecret: ClackSdkSecrets["get"]): FindTvDeps {
  return {
    loadToken: () => loadTmdbReadToken(getSecret),
    search: searchTv,
    fetchImages,
    fetchImageBytes,
  };
}

export function createFindTvTool(deps: FindTvDeps) {
  return createBackdropTool<TmdbTvResult>(
    {
      toolName: "find_tv",
      description: DESCRIPTION,
      titleSchemaDescription: "TV series name only, e.g. 'Game of Thrones'.",
      yearSchemaDescription: "Year the series first aired, e.g. 2011.",
      kind: "tv",
      subjectIdPrefix: "tmdb:tv-",
      titleOf: (result) => result.name,
    },
    deps,
  );
}
