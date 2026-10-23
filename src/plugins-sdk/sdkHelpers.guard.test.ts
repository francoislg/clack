import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as facade from "./sdk.js";
import { createTestClackSdk } from "./testHelpers.js";

const facadeKeys = Object.keys(facade);

describe("façade helpers on the injected SDK", () => {
  it("the façade exports at least one value", () => {
    expect(facadeKeys.length).toBeGreaterThan(0);
  });

  it.each(facadeKeys)("sdk.%s is the façade export", (key) => {
    const { sdk } = createTestClackSdk("guard", mkdtempSync(join(tmpdir(), "sdk-helpers-guard-")));
    expect(Reflect.get(sdk, key)).toBe(Reflect.get(facade, key));
  });
});
