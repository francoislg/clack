import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const packageJsonZod = z.object({
  exports: z.object({
    "./plugin-sdk": z.record(z.string(), z.string()),
  }),
});

describe("package.json exports", () => {
  it("exposes ./plugin-sdk as types only", () => {
    const parsed = packageJsonZod.parse(
      JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")),
    );
    expect(parsed.exports["./plugin-sdk"]).toStrictEqual({
      types: "./dist/plugins-sdk/sdk.d.ts",
    });
  });
});
