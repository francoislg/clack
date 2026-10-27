import type { ClackSdk, ClackPlugin } from "../../plugins-sdk/sdk.js";
import { createFindImageTool, defaultFindImageDeps } from "./findImage.js";

export const braveImageSearchPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  sdk.registerDictionary({
    en: { "label.find_image": "Searching Brave Images — {query}" },
    fr: { "label.find_image": "Recherche d'images Brave — {query}" },
  });

  // Registered on the on-demand `brave-image-search:search` group, so the tool resolves to
  // `mcp__brave-image-search_search__find_image`; trivia's question and prep runs pre-attach the
  // group. Trivia discovers it by the tool's DESCRIPTION, not its name. Loads even when BRAVE_API_KEY is
  // unset — the tool then returns `keyMissing` on every call so trivia's visual subflow silently moves on.
  const search = sdk.registerToolGroup("search", {
    description:
      "Brave web image search (find_image): a trivia image source, the last-resort fallback for visual trivia questions no other image source covers.",
  });
  search.registerTool(
    "member",
    createFindImageTool(defaultFindImageDeps((key) => sdk.secrets.get(key))),
    sdk.t("label.find_image"),
  );
};
