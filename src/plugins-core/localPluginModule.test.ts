import { describe, expect, it } from "vitest";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { localPluginEntryFile, localPluginModuleUrl } from "./localPluginModule.js";

describe("localPluginEntryFile", () => {
  it("keeps a path with an extension", () => {
    expect(localPluginEntryFile("/srv/data/plugins/acme-notes/index.mjs")).toBe(
      "/srv/data/plugins/acme-notes/index.mjs",
    );
  });

  it("maps a folder path to its index.js", () => {
    const folder = resolve("/srv/data/plugins/acme-notes");
    expect(localPluginEntryFile(folder)).toBe(join(folder, "index.js"));
  });
});

describe("localPluginModuleUrl", () => {
  const absPath = "/srv/data/plugins/my-gifs/index.js";

  it("returns the same URL for the same content", () => {
    expect(localPluginModuleUrl(absPath, "export const a = 1;")).toBe(
      localPluginModuleUrl(absPath, Buffer.from("export const a = 1;")),
    );
  });

  it("returns a different URL for different content", () => {
    expect(localPluginModuleUrl(absPath, "a")).not.toBe(localPluginModuleUrl(absPath, "b"));
  });

  it("starts with the path's file URL and carries a 16-hex-char version", () => {
    const url = localPluginModuleUrl(absPath, "content");
    const fileUrl = pathToFileURL(absPath).href;
    expect(url.startsWith(`${fileUrl}?`)).toBe(true);
    expect(new URL(url).searchParams.get("v")).toMatch(/^[0-9a-f]{16}$/);
  });
});
