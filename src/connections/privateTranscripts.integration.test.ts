import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stub } from "../testStubs.js";
import type { PrivateConversation } from "../claude/privateConversations.js";
import type { SessionContext } from "../sessions.js";
import {
  purgePrivateConversations,
  type PurgePrivateConversationsDeps,
} from "./privateTranscripts.js";

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER_UUID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

let root: string;

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(root, join(e.parentPath, e.name)))
    .sort();
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "clack-private-transcripts-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("purgePrivateConversations (real files)", () => {
  it("deletes the user's transcript file and folder, keeping other transcripts", async () => {
    const projectA = join(root, "projects", "a");
    await mkdir(join(projectA, UUID, "tool-results"), { recursive: true });
    await writeFile(join(projectA, `${UUID}.jsonl`), "{}\n");
    await writeFile(join(projectA, UUID, "tool-results", "x"), "result");
    await writeFile(join(projectA, `${OTHER_UUID}.jsonl`), "{}\n");

    const entry: PrivateConversation = { userId: "U1", sdkSessionId: UUID };
    const deps: PurgePrivateConversationsDeps = {
      listSessionIds: vi.fn(async () => ["S1"]),
      getSession: vi.fn(async () =>
        stub<SessionContext>({ sessionId: "S1", privateConversations: [entry] }),
      ),
      removePrivateConversation: vi.fn(async () => entry),
      getClaudeConfigDir: () => root,
      readdir: (path) => readdir(path),
      rm: (path, options) => rm(path, options),
      deletePrivateDownloads: vi.fn(async () => 0),
    };

    await expect(purgePrivateConversations("U1", deps)).resolves.toBe(1);

    expect(await listFiles(root)).toEqual([join("projects", "a", `${OTHER_UUID}.jsonl`)]);
  });
});
