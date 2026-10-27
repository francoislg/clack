import type { ClackSdk, ClackPlugin } from "../../plugins-sdk/sdk.js";
import { createFindGifTool, defaultFindGifDeps } from "./findGif.js";
import { GIPHY_USAGE_INSTRUCTION } from "./usageInstruction.js";

export const giphyPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  sdk.registerDictionary({
    en: { "label.find_gif": "Finding a GIF — {query}" },
    fr: { "label.find_gif": "Recherche d'un GIF — {query}" },
  });
  const gifs = sdk.registerToolGroup("gifs", {
    description:
      "Giphy GIF search (find_gif): use it to add a real GIF to a celebratory or playful reply.",
  });
  gifs.addInstruction("user", "usage", GIPHY_USAGE_INSTRUCTION);

  gifs.registerTool(
    "member",
    createFindGifTool(defaultFindGifDeps((key) => sdk.secrets.get(key))),
    sdk.t("label.find_gif"),
  );
};
