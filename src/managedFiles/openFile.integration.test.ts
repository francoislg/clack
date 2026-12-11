import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DATA_DENY_REASON,
  createCredentialGuard,
  queryDataAccess,
  type DataAccess,
} from "../agentSandbox/credentialGuard.js";
import type { Config } from "../config.js";
import { stub } from "../testStubs.js";
import { clearLedgerCache, loadLedger } from "./ledger.js";
import {
  defaultOpenFileDeps,
  openFile,
  type FileLoadResult,
  type OpenFileDeps,
  type OpenFileInput,
  type OpenFileResult,
} from "./openFile.js";
import { clearPdfPageCountsForTesting } from "./pdfPageCounts.js";

const paths = vi.hoisted(() => ({ tmp: "" }));

vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  return {
    ...actual,
    getDataDir: () => paths.tmp,
    getDownloadsDir: () => join(paths.tmp, "downloads"),
    getRepositoriesDir: () => join(paths.tmp, "repositories"),
    getDefaultConfigurationDir: () => join(paths.tmp, "default_configuration"),
    getConfigurationDir: () => join(paths.tmp, "configuration"),
    getFileLedgerPath: () => join(paths.tmp, "state", "file-ledger.json"),
    getConfig: () => stub<Config>({ tester: {} }),
  };
});

const PDF_BYTES = Buffer.from("%PDF-1.4\n%%EOF\n");

function downloads(...segments: string[]): string {
  return join(paths.tmp, "downloads", ...segments);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function depsWithPages(pages: number): OpenFileDeps {
  return { ...defaultOpenFileDeps, pdfPageCount: vi.fn().mockResolvedValue(pages) };
}

function loader(bytes: Buffer) {
  return vi.fn<() => Promise<FileLoadResult>>().mockResolvedValue({ ok: true, bytes });
}

function textOf(result: OpenFileResult): string {
  const block = result.content[0];
  if (block?.type !== "text") throw new Error("expected a text block");
  return block.text;
}

function pathOf(result: OpenFileResult): string {
  const match = /^Path: (.+)$/m.exec(textOf(result));
  if (!match?.[1]) throw new Error("expected a Path line");
  return match[1];
}

function privatePdf(sourceId: string, load: OpenFileInput["load"]): OpenFileInput {
  return {
    name: `${sourceId}.pdf`,
    mimeType: "application/pdf",
    sourceId,
    version: "v1",
    load,
    scope: { kind: "private", userId: "U1", sessionId: "S1" },
  };
}

function hookFor(access: DataAccess): HookCallback {
  return createCredentialGuard({
    protectedRoots: [join(paths.tmp, "secure")],
    dataDir: paths.tmp,
    access: () => access,
  }).hooks[0];
}

async function runHook(access: DataAccess, toolName: string, toolInput: unknown) {
  return hookFor(access)(
    {
      hook_event_name: "PreToolUse",
      session_id: "s",
      transcript_path: "/t",
      cwd: paths.tmp,
      tool_name: toolName,
      tool_input: toolInput,
      tool_use_id: "u",
    },
    "u",
    { signal: new AbortController().signal },
  );
}

const ALLOWED = { continue: true };
const DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: DATA_DENY_REASON,
  },
};

beforeEach(async () => {
  paths.tmp = await mkdtemp(join(tmpdir(), "clack-open-file-"));
  clearLedgerCache();
  clearPdfPageCountsForTesting();
});

afterEach(async () => {
  clearLedgerCache();
  await rm(paths.tmp, { recursive: true, force: true });
});

describe("openFile (integration)", () => {
  it("saves a private PDF in the private folder and records it in the ledger", async () => {
    const result = await openFile(privatePdf("F1", loader(PDF_BYTES)), depsWithPages(40));

    const saved = downloads("private+U1+S1", "F1.pdf");
    expect(await exists(saved)).toBe(true);
    expect(await readFile(saved)).toEqual(PDF_BYTES);
    const entry = (await loadLedger()).find((e) => e.path === "private+U1+S1/F1.pdf");
    expect(entry).toMatchObject({
      root: "downloads",
      owner: "private+U1+S1",
      sourceId: "F1",
      version: "v1",
      pageCount: 40,
    });
    expect(textOf(result)).toContain(saved);
  });

  it("saves a shared text file under the session folder and returns its text", async () => {
    const result = await openFile(
      {
        name: "notes.txt",
        mimeType: "text/plain",
        sourceId: "F2",
        load: loader(Buffer.from("hello world")),
        scope: { kind: "shared", sessionId: "S1" },
      },
      depsWithPages(1),
    );

    expect(await readFile(downloads("S1", "notes.txt"), "utf8")).toBe("hello world");
    expect(textOf(result)).toContain("hello world");
  });

  it("reuses the saved copy of the same version in the same scope", async () => {
    const load = loader(PDF_BYTES);
    const deps = depsWithPages(3);

    const first = await openFile(privatePdf("F3", load), deps);
    const second = await openFile(privatePdf("F3", load), deps);

    expect(load).toHaveBeenCalledTimes(1);
    expect(pathOf(second)).toBe(pathOf(first));
  });

  it("loads and saves a second file for a new version", async () => {
    const load = loader(PDF_BYTES);
    const deps = depsWithPages(3);

    const first = await openFile(privatePdf("F4", load), deps);
    const second = await openFile({ ...privatePdf("F4", load), version: "v2" }, deps);

    expect(load).toHaveBeenCalledTimes(2);
    expect(pathOf(second)).not.toBe(pathOf(first));
    expect(await exists(pathOf(first))).toBe(true);
    expect(await exists(pathOf(second))).toBe(true);
    const entries = (await loadLedger()).filter((e) => e.sourceId === "F4");
    expect(entries.map((e) => e.version).sort()).toEqual(["v1", "v2"]);
  });

  it("lets only the owner's private run read the private PDF", async () => {
    const path = pathOf(await openFile(privatePdf("F5", loader(PDF_BYTES)), depsWithPages(40)));
    const input = { file_path: path, pages: "1-20" };

    expect(
      await runHook(queryDataAccess({ sessionId: "S1", privateUserId: "U1" }), "Read", input),
    ).toEqual(ALLOWED);
    expect(await runHook(queryDataAccess({ sessionId: "S1" }), "Read", input)).toEqual(DENIED);
    expect(
      await runHook(queryDataAccess({ sessionId: "S1", privateUserId: "U2" }), "Read", input),
    ).toEqual(DENIED);
  });

  it("refuses a whole read of a long PDF and allows one of a short PDF", async () => {
    const access = queryDataAccess({ sessionId: "S1", privateUserId: "U1" });
    const longPath = pathOf(await openFile(privatePdf("F6", loader(PDF_BYTES)), depsWithPages(40)));
    const shortPath = pathOf(
      await openFile(privatePdf("F7", loader(PDF_BYTES)), depsWithPages(12)),
    );

    const denied = await runHook(access, "Read", { file_path: longPath });
    expect(denied).toMatchObject({
      hookSpecificOutput: {
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("40 pages"),
      },
    });
    expect(await runHook(access, "Read", { file_path: shortPath })).toEqual(ALLOWED);
  });
});
