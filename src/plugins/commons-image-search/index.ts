import type { ClackSdk, ClackPlugin } from "../../plugins-sdk/sdk.js";
import { createFindSubjectTool } from "./findSubject.js";

export const commonsImageSearchPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  sdk.registerDictionary({
    en: { "label.find_subject": "Searching Wikimedia — {wikipedia_title}" },
    fr: { "label.find_subject": "Recherche Wikimédia — {wikipedia_title}" },
  });

  // Registered on the on-demand `commons-image-search:search` group, so the tool resolves to
  // `mcp__commons-image-search_search__find_subject`; trivia's question and prep runs pre-attach
  // the group. Trivia discovers it by the tool's DESCRIPTION, not its name. No API key, no config required.
  const search = sdk.registerToolGroup("search", {
    description:
      "Wikipedia and Wikimedia Commons image search (find_subject): a trivia image source for visual questions about notable subjects such as people, places, landmarks and artworks.",
  });
  search.registerTool("member", createFindSubjectTool(), sdk.t("label.find_subject"));
};
