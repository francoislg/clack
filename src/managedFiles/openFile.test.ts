import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { logger } from "../logger.js";
import type { FileLedgerEntry } from "./ledger.js";
import { openFile, type OpenFileDeps, type OpenFileInput } from "./openFile.js";
import { clearPdfPageCountsForTesting, pdfPageCountOf } from "./pdfPageCounts.js";

type Deps = { [K in keyof OpenFileDeps]: ReturnType<typeof vi.fn<OpenFileDeps[K]>> };

let deps: Deps;
let load: ReturnType<typeof vi.fn<OpenFileInput["load"]>>;

const SHARED = { kind: "shared", sessionId: "S1" } as const;
const PRIVATE = { kind: "private", userId: "U1", sessionId: "S1" } as const;

function input(overrides: Partial<OpenFileInput> = {}): OpenFileInput {
  return {
    name: "report.pdf",
    mimeType: "application/pdf",
    sourceId: "F1",
    load,
    scope: SHARED,
    ...overrides,
  };
}

function entry(overrides: Partial<FileLedgerEntry> = {}): FileLedgerEntry {
  return {
    root: "downloads",
    path: "S1/report.pdf",
    owner: "S1",
    createdAt: "2026-12-01T00:00:00.000Z",
    sourceId: "F1",
    ...overrides,
  };
}

function textOf(result: Awaited<ReturnType<typeof openFile>>): string {
  const block = result.content[0];
  return block?.type === "text" ? block.text : "";
}

beforeEach(() => {
  clearPdfPageCountsForTesting();
  load = vi.fn<OpenFileInput["load"]>().mockResolvedValue({ ok: true, bytes: Buffer.from("PDF") });
  deps = {
    createFile: vi.fn<OpenFileDeps["createFile"]>(
      async (opts) => `/data/downloads/${opts.owner}/${opts.name}`,
    ),
    loadLedger: vi.fn<OpenFileDeps["loadLedger"]>().mockResolvedValue([]),
    updateLedger: vi.fn<OpenFileDeps["updateLedger"]>().mockResolvedValue(undefined),
    downloadsDir: vi.fn<OpenFileDeps["downloadsDir"]>(() => "/data/downloads"),
    exists: vi.fn<OpenFileDeps["exists"]>().mockResolvedValue(true),
    readFile: vi.fn<OpenFileDeps["readFile"]>().mockResolvedValue(Buffer.from("saved")),
    pdfPageCount: vi.fn<OpenFileDeps["pdfPageCount"]>().mockResolvedValue(undefined),
  };
});

describe("openFile", () => {
  it("saves a PDF, records its page count and points Claude at the path", async () => {
    deps.pdfPageCount.mockResolvedValue(12);
    const result = await openFile(input(), deps);
    const path = "/data/downloads/S1/report.pdf";
    const text = textOf(result);
    expect(text).toContain("Pages: 12");
    expect(text).toContain(`Path: ${path}`);
    expect(text).toContain("Call the Read tool");
    expect(deps.pdfPageCount).toHaveBeenCalledWith(path);
    expect(pdfPageCountOf(path)).toBe(12);
    const mutate = deps.updateLedger.mock.calls[0]?.[0];
    const other = entry({ path: "S1/other.pdf" });
    expect(mutate?.([entry(), other])).toEqual([entry({ pageCount: 12 }), other]);
  });

  it("tells Claude to read a long PDF in page ranges", async () => {
    deps.pdfPageCount.mockResolvedValue(120);
    const text = textOf(await openFile(input(), deps));
    expect(text).toContain("It has 120 pages");
    expect(text).toContain("at most 20 pages");
    expect(text).toContain('"1-20"');
  });

  it("reports unknown pages and records nothing", async () => {
    const text = textOf(await openFile(input(), deps));
    expect(text).toContain("Pages: unknown");
    expect(pdfPageCountOf("/data/downloads/S1/report.pdf")).toBeUndefined();
    expect(deps.updateLedger).not.toHaveBeenCalled();
  });

  it("returns a PNG as an image block", async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    load.mockResolvedValue({ ok: true, bytes });
    const result = await openFile(input({ name: "a.png", mimeType: "image/png" }), deps);
    expect(result.content).toEqual([
      { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
    ]);
  });

  it("returns a CSV as text", async () => {
    load.mockResolvedValue({ ok: true, bytes: Buffer.from("a,b\n1,2") });
    const result = await openFile(input({ name: "t.csv", mimeType: "text/csv" }), deps);
    expect(textOf(result)).toBe("File: t.csv\n\na,b\n1,2");
  });

  it("decodes invalid UTF-8 with replacement characters", async () => {
    load.mockResolvedValue({ ok: true, bytes: Buffer.from([0x61, 0xff, 0x62]) });
    const result = await openFile(input({ name: "t.txt", mimeType: "text/plain" }), deps);
    expect(textOf(result)).toContain("a�b");
  });

  it("describes an unsupported file without loading or saving it", async () => {
    const result = await openFile(
      input({ name: "a.zip", mimeType: "application/zip", size: 2048 }),
      deps,
    );
    const text = textOf(result);
    expect(text).toContain("File: a.zip");
    expect(text).toContain("Size: 2.0 KB");
    expect(text).toContain("This format cannot be opened");
    expect(load).not.toHaveBeenCalled();
    expect(deps.createFile).not.toHaveBeenCalled();
  });

  it("returns the loader's error and saves nothing", async () => {
    load.mockResolvedValue({ ok: false, error: "no access" });
    const result = await openFile(input(), deps);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("no access");
    expect(deps.createFile).not.toHaveBeenCalled();
  });

  it("saves a shared file under the session with its own name", async () => {
    await openFile(input({ version: "v3" }), deps);
    expect(deps.createFile).toHaveBeenCalledWith({
      root: "downloads",
      owner: "S1",
      name: "report.pdf",
      data: Buffer.from("PDF"),
      meta: { sourceId: "F1", version: "v3" },
    });
  });

  it("saves a private file under the private owner, named by its source id", async () => {
    await openFile(input({ name: "Salaries 2026.pdf", sourceId: "1AbC", scope: PRIVATE }), deps);
    expect(deps.createFile).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "private+U1+S1", name: "1AbC.pdf" }),
    );
    expect(JSON.stringify(deps.createFile.mock.calls[0])).not.toContain("Salaries");
  });

  it("reuses a saved copy of the same version", async () => {
    deps.loadLedger.mockResolvedValue([entry({ version: "v1", pageCount: 40 })]);
    const text = textOf(await openFile(input({ version: "v1" }), deps));
    const path = "/data/downloads/S1/report.pdf";
    expect(load).not.toHaveBeenCalled();
    expect(deps.createFile).not.toHaveBeenCalled();
    expect(deps.pdfPageCount).not.toHaveBeenCalled();
    expect(deps.exists).toHaveBeenCalledWith(path);
    expect(text).toContain(`Path: ${path}`);
    expect(pdfPageCountOf(path)).toBe(40);
  });

  it("still returns the PDF result when recording the page count fails", async () => {
    deps.pdfPageCount.mockResolvedValue(12);
    deps.updateLedger.mockRejectedValue(new Error("disk full"));
    const path = "/data/downloads/S1/report.pdf";
    const text = textOf(await openFile(input(), deps));
    expect(text).toContain("Pages: 12");
    expect(text).toContain(`Path: ${path}`);
    expect(pdfPageCountOf(path)).toBe(12);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });

  it("counts and records the pages of a reused PDF saved without a count", async () => {
    deps.loadLedger.mockResolvedValue([entry()]);
    deps.pdfPageCount.mockResolvedValue(7);
    const path = "/data/downloads/S1/report.pdf";
    const text = textOf(await openFile(input(), deps));
    expect(load).not.toHaveBeenCalled();
    expect(deps.pdfPageCount).toHaveBeenCalledWith(path);
    expect(text).toContain("Pages: 7");
    expect(pdfPageCountOf(path)).toBe(7);
    const mutate = deps.updateLedger.mock.calls[0]?.[0];
    expect(mutate?.([entry()])).toEqual([entry({ pageCount: 7 })]);
  });

  it("names a shared file by its source id when its own name is not a safe segment", async () => {
    await openFile(input({ name: ".." }), deps);
    expect(deps.createFile).toHaveBeenCalledWith(
      expect.objectContaining({ owner: "S1", name: "F1.pdf" }),
    );
  });

  it("reuses a saved image by reading its bytes", async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    deps.loadLedger.mockResolvedValue([entry({ path: "S1/a.png" })]);
    deps.readFile.mockResolvedValue(bytes);
    const result = await openFile(input({ name: "a.png", mimeType: "image/png" }), deps);
    expect(deps.readFile).toHaveBeenCalledWith("/data/downloads/S1/a.png");
    expect(load).not.toHaveBeenCalled();
    expect(result.content).toEqual([
      { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
    ]);
  });

  it("loads again when the saved copy is another version", async () => {
    deps.loadLedger.mockResolvedValue([entry({ version: "v1" })]);
    await openFile(input({ version: "v2" }), deps);
    expect(load).toHaveBeenCalled();
  });

  it("loads again when the saved copy belongs to another scope", async () => {
    deps.loadLedger.mockResolvedValue([entry()]);
    await openFile(input({ scope: PRIVATE }), deps);
    expect(load).toHaveBeenCalled();
  });

  it("loads again when the saved file no longer exists", async () => {
    deps.loadLedger.mockResolvedValue([entry()]);
    deps.exists.mockResolvedValue(false);
    await openFile(input(), deps);
    expect(load).toHaveBeenCalled();
  });
});
