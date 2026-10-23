import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPluginEntryWatcher } from "./pluginEntryWatcher.js";
import { importLocalPlugin } from "./plugins-core/localPluginModule.js";
import type { ClackSdk } from "./plugins-sdk/sdk.js";
import { stub } from "./testStubs.js";

let dir: string;
let folder: string;
let entry: string;
let stop: (() => void) | undefined;

function source(marker: string): string {
  return `export const plugin = async () => ${JSON.stringify(marker)};\n`;
}

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Starts the watcher, then lets late events for the beforeEach write (macOS
 * FSEvents can report a file created just before the watch began) fire and
 * clears them, so each test sees only its own changes.
 */
async function watchEntry(): Promise<{
  onChange: ReturnType<typeof vi.fn<(entry: string) => void>>;
  changed: Promise<void>;
}> {
  let resolve: () => void = () => {};
  const onChange = vi.fn<(entry: string) => void>(() => resolve());
  stop = startPluginEntryWatcher([entry], onChange);
  await wait(700);
  onChange.mockClear();
  const changed = new Promise<void>((r) => {
    resolve = r;
  });
  return { onChange, changed };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clack-entry-watcher-"));
  folder = join(dir, "acme-notes");
  mkdirSync(folder);
  entry = join(folder, "index.js");
  writeFileSync(entry, source("v1"));
});

afterEach(() => {
  stop?.();
  stop = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("startPluginEntryWatcher", () => {
  it("reports a replacement by rename once, and the re-import sees the new code", async () => {
    const first = await importLocalPlugin(entry);
    expect(await first?.(stub<ClackSdk>({}))).toBe("v1");

    const { onChange, changed } = await watchEntry();
    const tmp = join(folder, "index.js.tmp");
    writeFileSync(tmp, source("v2"));
    renameSync(tmp, entry);

    await changed;
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(entry);

    await wait(700);
    expect(onChange).toHaveBeenCalledTimes(1);

    const second = await importLocalPlugin(entry);
    expect(await second?.(stub<ClackSdk>({}))).toBe("v2");
  }, 5000);

  it("ignores other files in the entry's folder", async () => {
    const { onChange } = await watchEntry();
    writeFileSync(join(folder, "notes.json"), "{}\n");

    await wait(800);
    expect(onChange).not.toHaveBeenCalled();
  }, 5000);

  it("reports an in-place rewrite once", async () => {
    const { onChange, changed } = await watchEntry();
    writeFileSync(entry, source("v3"));

    await changed;
    await wait(700);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(entry);
  }, 5000);
});
