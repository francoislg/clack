import { describe, it, expect, beforeEach } from "vitest";
import {
  _resetTriviaConfigBridge,
  initTriviaConfigBridge,
  loadTriviaConfig,
} from "./configBridge.js";
import { createFakeSdk, type FakeSdk } from "../testHelpers.fakeSdk.js";

describe("questionLayout — workspace parsing (config bridge)", () => {
  let sdk: FakeSdk;

  beforeEach(() => {
    _resetTriviaConfigBridge();
    sdk = createFakeSdk().sdk;
  });

  it("leaves questionLayout unset when absent", async () => {
    await sdk.writeFile("config.json", JSON.stringify({}));
    await initTriviaConfigBridge(sdk);
    expect(loadTriviaConfig()?.questionLayout).toBeUndefined();
  });

  it("keeps a valid value", async () => {
    await sdk.writeFile("config.json", JSON.stringify({ questionLayout: "container" }));
    await initTriviaConfigBridge(sdk);
    expect(loadTriviaConfig()?.questionLayout).toBe("container");
  });

  it("warns naming the field and does not apply an unknown value", async () => {
    await sdk.writeFile("config.json", JSON.stringify({ questionLayout: "grid" }));
    await initTriviaConfigBridge(sdk);
    expect(loadTriviaConfig()?.questionLayout).toBeUndefined();
    expect(sdk.logger.warn).toHaveBeenCalledWith(
      `Trivia plugin config: 'trivia.questionLayout': must be "card" or "container" (got "grid")`,
    );
  });
});
