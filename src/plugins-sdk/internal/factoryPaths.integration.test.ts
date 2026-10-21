import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createTestClackSdk } from "../testHelpers.js";

describe("plugin file paths: realpath containment", () => {
  let root: string;
  let dataDir: string;
  let pluginDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "clack-sdk-paths-"));
    dataDir = join(root, "plugins");
    pluginDir = join(dataDir, "demo");
    outsideDir = join(root, "outside");
    await mkdir(pluginDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(join(outsideDir, "secret.json"), '{"secret":true}');
    await symlink(outsideDir, join(pluginDir, "link"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("refuses reading a file through a symlink that leaves the plugin folder", async () => {
    const { sdk } = createTestClackSdk("demo", dataDir);
    await expect(sdk.readFile("link/secret.json")).rejects.toThrow(
      /escapes the plugin data folder/,
    );
    await expect(sdk.readFileBuffer("link/secret.json")).rejects.toThrow(
      /escapes the plugin data folder/,
    );
  });

  it("refuses creating a new file under a symlinked folder outside the plugin folder", async () => {
    const { sdk } = createTestClackSdk("demo", dataDir);
    await expect(sdk.writeFile("link/new/evil.json", "{}")).rejects.toThrow(
      /escapes the plugin data folder/,
    );
    expect(existsSync(join(outsideDir, "new"))).toBe(false);
  });

  it("refuses watching a file through a symlink that leaves the plugin folder", () => {
    const { sdk } = createTestClackSdk("demo", dataDir);
    expect(() => sdk.watchFile("link/secret.json", () => {})).toThrow(
      /escapes the plugin data folder/,
    );
  });

  it("allows a new nested file whose parents are missing", async () => {
    const { sdk } = createTestClackSdk("demo", dataDir);
    await sdk.writeFile("a/b/c.json", '{"ok":true}');
    expect(await readFile(join(pluginDir, "a/b/c.json"), "utf-8")).toBe('{"ok":true}');
  });

  it("allows a plain existing file", async () => {
    await writeFile(join(pluginDir, "plain.json"), "[]");
    const { sdk } = createTestClackSdk("demo", dataDir);
    expect(await sdk.readFile("plain.json")).toBe("[]");
  });

  it("allows writing when the plugin folder does not exist yet", async () => {
    const { sdk } = createTestClackSdk("fresh", dataDir);
    await sdk.writeFile("x.json", "{}");
    expect(await readFile(join(dataDir, "fresh", "x.json"), "utf-8")).toBe("{}");
  });
});
