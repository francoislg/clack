import type { ClackSdk, ClackPlugin } from "../../plugins-sdk/sdk.js";
import { createFindGifTool, defaultFindGifDeps } from "./findGif.js";
import { TENOR_GIF_USAGE_INSTRUCTION } from "./usageInstruction.js";

export const tenorGifPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  sdk.registerDictionary({
    en: { "label.find_gif": "Finding a GIF — {query}" },
    fr: { "label.find_gif": "Recherche d'un GIF — {query}" },
  });
  const gifs = sdk.registerToolGroup("gifs", {
    description:
      "Tenor GIF search (find_gif): use it to add a real GIF to a celebratory or playful reply.",
  });
  gifs.addInstruction("user", "usage", TENOR_GIF_USAGE_INSTRUCTION);

  gifs.registerTool(
    "member",
    createFindGifTool(defaultFindGifDeps((key) => sdk.secrets.get(key))),
    sdk.t("label.find_gif"),
  );
};
