import { describe, expect, it } from "vitest";
import { withPluginTopics } from "./pluginTopics.js";

const PLUGINS = new Set(["trivia", "idler", "clack"]);

describe("withPluginTopics", () => {
  it("returns the topics unchanged when none names a loaded plugin's group", () => {
    expect(withPluginTopics(["response-rendering", "metabase"], PLUGINS)).toEqual([
      "response-rendering",
      "metabase",
    ]);
  });

  it("adds each loaded plugin owning a group topic once, after the topics", () => {
    expect(
      withPluginTopics(["trivia:rounds", "response-rendering", "trivia:management"], PLUGINS),
    ).toEqual(["trivia:rounds", "response-rendering", "trivia:management", "trivia"]);
  });

  it("does not add a plugin that is not loaded", () => {
    expect(withPluginTopics(["giphy:gifs"], PLUGINS)).toEqual(["giphy:gifs"]);
  });

  it("adds the plugin actor when it is a loaded plugin", () => {
    expect(withPluginTopics([], PLUGINS, "idler")).toEqual(["idler"]);
    expect(withPluginTopics([], PLUGINS, "unknown")).toEqual([]);
  });

  it("does not repeat a plugin already in the topics or named twice", () => {
    expect(withPluginTopics(["trivia", "trivia:rounds"], PLUGINS, "trivia")).toEqual([
      "trivia",
      "trivia:rounds",
    ]);
  });

  it("never adds clack", () => {
    expect(withPluginTopics(["clack:scheduling"], PLUGINS, "clack")).toEqual(["clack:scheduling"]);
  });
});
