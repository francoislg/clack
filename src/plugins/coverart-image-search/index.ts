import type { ClackSdk, ClackPlugin } from "../../plugins-sdk/sdk.js";
import { createFindAlbumTool } from "./findAlbum.js";

export const coverartImageSearchPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  sdk.registerDictionary({
    en: { "label.find_album": "Searching album covers — {album|vague_query}" },
    fr: { "label.find_album": "Recherche de pochettes d'album — {album|vague_query}" },
  });

  // Registered on the on-demand `coverart-image-search:search` group, so the tool resolves to
  // `mcp__coverart-image-search_search__find_album`; trivia's question and prep runs pre-attach
  // the group. Trivia discovers it by the tool's DESCRIPTION, not its name. No API key, no config required.
  const search = sdk.registerToolGroup("search", {
    description:
      "Album cover art search (find_album): a trivia image source for visual questions about music albums.",
  });
  search.registerTool("member", createFindAlbumTool(), sdk.t("label.find_album"));
};
