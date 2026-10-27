import { afterEach, describe, expect, it } from "vitest";
import type { PluginLoadResult } from "../plugins-sdk/sdk.js";
import { stub } from "../testStubs.js";
import { getLoadedPluginIntegrations, setLoadedPlugins } from "./state.js";

describe("getLoadedPluginIntegrations", () => {
  afterEach(() => {
    setLoadedPlugins({ results: [] });
  });

  it("emits on-demand groups as non-always-load entries and leaves cron groups out", () => {
    setLoadedPlugins({
      results: [
        stub<PluginLoadResult>({
          name: "trivia",
          mcpServers: [
            {
              key: "management",
              fullName: "trivia:management",
              kind: "onDemand",
              description: "Manage games",
            },
            { key: "rounds", fullName: "trivia:rounds", kind: "cron" },
          ],
        }),
      ],
    });

    expect(getLoadedPluginIntegrations()).toEqual([
      {
        name: "trivia:management",
        description: "Manage games",
        alwaysLoad: false,
        pluginName: "trivia",
      },
    ]);
  });
});
