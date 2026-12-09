import { describe, it, expect } from "vitest";
import { stub } from "../testStubs.js";
import type { Config } from "../config.js";
import { isAutoTestOn } from "./autoTest.js";

describe("isAutoTestOn", () => {
  it("uses the entry's true over a config of off", () => {
    expect(
      isAutoTestOn({ autoTest: true }, stub<Config>({ codeChannels: { autoTest: "off" } })),
    ).toBe(true);
  });

  it("uses the entry's false over a config of always", () => {
    expect(
      isAutoTestOn({ autoTest: false }, stub<Config>({ codeChannels: { autoTest: "always" } })),
    ).toBe(false);
  });

  it("follows the config when the entry has no setting", () => {
    expect(isAutoTestOn({}, stub<Config>({ codeChannels: { autoTest: "always" } }))).toBe(true);
    expect(isAutoTestOn({}, stub<Config>({ codeChannels: { autoTest: "off" } }))).toBe(false);
    expect(isAutoTestOn({}, stub<Config>({ codeChannels: { autoTest: "ask" } }))).toBe(false);
    expect(isAutoTestOn({}, stub<Config>({}))).toBe(false);
  });
});
