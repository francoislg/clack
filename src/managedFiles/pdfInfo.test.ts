import { describe, expect, it, vi } from "vitest";
import { parsePdfInfoPages, pdfPageCount, type PdfInfoDeps } from "./pdfInfo.js";

const SAMPLE_OUTPUT = [
  "Title:           Quarterly report",
  "Producer:        pdfTeX-1.40.25",
  "CreationDate:    Mon Jan  1 10:00:00 2024 EST",
  "Tagged:          no",
  "Form:            none",
  "Pages:          37",
  "Encrypted:       no",
  "Page size:       612 x 792 pts (letter)",
  "PDF version:     1.5",
  "",
].join("\n");

const NO_PAGES_OUTPUT = ["Title:           Broken", "Encrypted:       no", ""].join("\n");

describe("parsePdfInfoPages", () => {
  it("returns the page count from pdfinfo output", () => {
    expect(parsePdfInfoPages(SAMPLE_OUTPUT)).toBe(37);
  });

  it("returns undefined when there is no Pages line", () => {
    expect(parsePdfInfoPages(NO_PAGES_OUTPUT)).toBeUndefined();
  });

  it("returns undefined for zero pages", () => {
    expect(parsePdfInfoPages("Pages: 0\n")).toBeUndefined();
  });
});

describe("pdfPageCount", () => {
  it("returns the parsed count and runs pdfinfo on the path", async () => {
    const run = vi.fn<PdfInfoDeps["run"]>().mockResolvedValue(SAMPLE_OUTPUT);
    await expect(pdfPageCount("/tmp/doc.pdf", { run })).resolves.toBe(37);
    expect(run).toHaveBeenCalledWith("/tmp/doc.pdf");
  });

  it("returns undefined when pdfinfo is missing", async () => {
    const error = Object.assign(new Error("spawn pdfinfo ENOENT"), { code: "ENOENT" });
    const run = vi.fn<PdfInfoDeps["run"]>().mockRejectedValue(error);
    await expect(pdfPageCount("/tmp/doc.pdf", { run })).resolves.toBeUndefined();
  });

  it("returns undefined when the output has no Pages line", async () => {
    const run = vi.fn<PdfInfoDeps["run"]>().mockResolvedValue(NO_PAGES_OUTPUT);
    await expect(pdfPageCount("/tmp/doc.pdf", { run })).resolves.toBeUndefined();
  });
});
