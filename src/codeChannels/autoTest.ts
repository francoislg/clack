import type { Config } from "../config.js";
import type { CodeChannelEntry } from "./registry.js";

/** Whether a channel's runs start a test run when they push: its own setting, else the config default. */
export function isAutoTestOn(entry: Pick<CodeChannelEntry, "autoTest">, config: Config): boolean {
  return entry.autoTest ?? config.codeChannels?.autoTest === "always";
}
