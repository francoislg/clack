import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { assertUniqueServiceNames, readJson } from "./serviceConfigFile.js";

describe("readJson", () => {
  it("reports a read failure", () => {
    const readTextFile = vi.fn((): string => {
      throw new Error("ENOENT");
    });
    const result = readJson("/x/services.json", { readTextFile });
    expect(readTextFile).toHaveBeenCalledWith("/x/services.json");
    expect(result).toEqual({
      ok: false,
      error: "Failed to read /x/services.json: Error: ENOENT",
    });
  });

  it("reports invalid JSON", () => {
    const result = readJson("/x/services.json", { readTextFile: vi.fn(() => "{not json") });
    expect(result).toEqual({
      ok: false,
      error: expect.stringMatching(/^Invalid JSON in \/x\/services\.json: /),
    });
  });

  it("returns the parsed JSON", () => {
    const result = readJson("/x/services.json", {
      readTextFile: vi.fn(() => '{"services":[]}'),
    });
    expect(result).toEqual({ ok: true, json: { services: [] } });
  });
});

describe("assertUniqueServiceNames", () => {
  const schema = z
    .object({ services: z.array(z.object({ name: z.string() })) })
    .superRefine((file, ctx) => assertUniqueServiceNames(file.services, ctx));

  it("accepts distinct names", () => {
    expect(schema.safeParse({ services: [{ name: "a" }, { name: "b" }] }).success).toBe(true);
  });

  it("flags the second occurrence of a duplicate name", () => {
    const result = schema.safeParse({ services: [{ name: "a" }, { name: "b" }, { name: "a" }] });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["services", 2, "name"],
        message: "duplicate service name 'a'",
      }),
    ]);
  });
});
