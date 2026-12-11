import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPdfPageCountsForTesting,
  pdfPageCountOf,
  recordPdfPageCount,
} from "./pdfPageCounts.js";

describe("pdfPageCounts", () => {
  beforeEach(clearPdfPageCountsForTesting);

  it("returns the count recorded for a path", () => {
    recordPdfPageCount("/data/downloads/s1/report.pdf", 12);
    expect(pdfPageCountOf("/data/downloads/s1/report.pdf")).toBe(12);
  });

  it("returns undefined for a path never recorded", () => {
    expect(pdfPageCountOf("/data/downloads/s1/unknown.pdf")).toBeUndefined();
  });

  it("replaces the count when a path is recorded again", () => {
    recordPdfPageCount("/data/downloads/s1/report.pdf", 12);
    recordPdfPageCount("/data/downloads/s1/report.pdf", 40);
    expect(pdfPageCountOf("/data/downloads/s1/report.pdf")).toBe(40);
  });
});
