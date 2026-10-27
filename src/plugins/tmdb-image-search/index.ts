import type { ClackSdk, ClackPlugin } from "../../plugins-sdk/sdk.js";
import { createFindMovieTool, defaultFindMovieDeps } from "./findMovie.js";
import { createFindTvTool, defaultFindTvDeps } from "./findTv.js";
import { createFindPersonTool, defaultFindPersonDeps } from "./findPerson.js";

export const tmdbImageSearchPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  sdk.registerDictionary({
    en: {
      "label.find_movie": "Searching TMDB movies — {query}",
      "label.find_tv": "Searching TMDB TV series — {query}",
      "label.find_person": "Searching TMDB people — {query}",
    },
    fr: {
      "label.find_movie": "Recherche de films TMDB — {query}",
      "label.find_tv": "Recherche de séries TMDB — {query}",
      "label.find_person": "Recherche de personnes TMDB — {query}",
    },
  });

  // Registered on the on-demand `tmdb-image-search:search` group, so the tools resolve to
  // `mcp__tmdb-image-search_search__find_movie` / `__find_tv` / `__find_person`; trivia's question
  // and prep runs pre-attach the group. Trivia discovers them by each tool's DESCRIPTION, not its name.
  // Loads even when TMDB_READ_TOKEN is unset — the tools then return `keyMissing` on every call
  // so trivia's visual subflow silently moves on.
  const getSecret = (key: string) => sdk.secrets.get(key);
  const search = sdk.registerToolGroup("search", {
    description:
      "TMDB image search (find_movie, find_tv, find_person): a trivia image source for visual questions about movies, TV series and actors.",
  });
  search.registerTool(
    "member",
    createFindMovieTool(defaultFindMovieDeps(getSecret)),
    sdk.t("label.find_movie"),
  );
  search.registerTool(
    "member",
    createFindTvTool(defaultFindTvDeps(getSecret)),
    sdk.t("label.find_tv"),
  );
  search.registerTool(
    "member",
    createFindPersonTool(defaultFindPersonDeps(getSecret)),
    sdk.t("label.find_person"),
  );
};
