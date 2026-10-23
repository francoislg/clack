import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importLocalPlugin } from "./localPluginModule.js";
import { loadPlugins } from "./registry.js";
import type { OwnerNoticeDeps } from "../slack/ownerDm.js";
import type { ClackPlugin, ClackSdk } from "../plugins-sdk/sdk.js";
import { stub } from "../testStubs.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clack-local-plugin-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writePlugin(name: string, files: Record<string, string>): string {
  const folder = join(dir, name);
  mkdirSync(folder, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(folder, file), content);
  }
  return join(folder, "index.js");
}

function markerPlugin(marker: string): string {
  return `export const plugin = async () => ${JSON.stringify(marker)};\n`;
}

/** What the plugin returns when called; test plugins return a marker string. */
async function markerOf(plugin: ClackPlugin | undefined): Promise<unknown> {
  return plugin?.(stub<ClackSdk>({}));
}

describe("importLocalPlugin", () => {
  it("loads a changed entry fresh and reuses an unchanged one", async () => {
    const entry = writePlugin("single", { "index.js": markerPlugin("one") });
    const first = await importLocalPlugin(entry);
    expect(await markerOf(first)).toBe("one");

    writeFileSync(entry, markerPlugin("two"));
    const second = await importLocalPlugin(entry);
    expect(second).not.toBe(first);
    expect(await markerOf(second)).toBe("two");

    const third = await importLocalPlugin(entry);
    expect(third).toBe(second);
  });

  it("loads a default-export plugin", async () => {
    const entry = writePlugin("defaulted", {
      "index.js": "export default async function () { return 'default'; }\n",
    });
    const plugin = await importLocalPlugin(entry);
    expect(await markerOf(plugin)).toBe("default");
  });

  it("prefers the named plugin export when both exports are functions", async () => {
    const entry = writePlugin("both", {
      "index.js":
        "export const plugin = async () => 'named';\nexport default async function () { return 'default'; }\n",
    });
    const plugin = await importLocalPlugin(entry);
    expect(await markerOf(plugin)).toBe("named");
  });

  it("returns undefined when neither export is a function", async () => {
    const entry = writePlugin("nofn", { "index.js": "export const plugin = 'not a function';\n" });
    expect(await importLocalPlugin(entry)).toBeUndefined();
  });

  it("does not re-version files the entry imports", async () => {
    const entry = writePlugin("twofile", {
      "index.js":
        "import { value } from './helper.js';\nexport const plugin = async () => value;\n",
      "helper.js": "export const value = 'old';\n",
    });
    const first = await importLocalPlugin(entry);
    expect(await markerOf(first)).toBe("old");

    writeFileSync(join(dir, "twofile", "helper.js"), "export const value = 'new';\n");
    const second = await importLocalPlugin(entry);
    expect(second).toBe(first);
    expect(await markerOf(second)).toBe("old");
  });

  it("resolves a directory to its index.js", async () => {
    writePlugin("folder", { "index.js": markerPlugin("from-folder") });
    const plugin = await importLocalPlugin(join(dir, "folder"));
    expect(await markerOf(plugin)).toBe("from-folder");
  });

  it("resolves a bare package import from Clack's own node_modules", async () => {
    const cacheRoot = join(process.cwd(), "node_modules", ".cache", "clack-tests");
    mkdirSync(cacheRoot, { recursive: true });
    const inRepoDir = mkdtempSync(join(cacheRoot, "local-plugin-"));
    try {
      const folder = join(inRepoDir, "acme-zod");
      mkdirSync(folder);
      const entry = join(folder, "index.js");
      writeFileSync(
        entry,
        'import { z } from "zod";\nexport const plugin = async () => z.string().parse("ok");\n',
      );
      const plugin = await importLocalPlugin(entry);
      expect(await markerOf(plugin)).toBe("ok");
    } finally {
      rmSync(inRepoDir, { recursive: true, force: true });
    }
  });
});

describe("loadPlugins with local entries", () => {
  it("records a broken entry's error and still loads a valid one", async () => {
    const broken = writePlugin("broken", { "index.js": "export function plugin( {\n" });
    const valid = writePlugin("valid", { "index.js": "export function plugin() {}\n" });
    const dataDir = join(dir, "data");
    mkdirSync(dataDir);
    const noticeDeps: OwnerNoticeDeps = {
      queueOwnerNotice: vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>(),
      flushOwnerNotices: vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>().mockResolvedValue(undefined),
    };

    const { results } = await loadPlugins([broken, valid], undefined, dataDir, noticeDeps);

    const brokenResult = results.find((r) => r.name === "broken");
    const validResult = results.find((r) => r.name === "valid");
    expect(brokenResult?.errors?.length ?? 0).toBeGreaterThan(0);
    expect(validResult).toBeDefined();
    expect(validResult?.errors ?? []).toEqual([]);
  });
});
