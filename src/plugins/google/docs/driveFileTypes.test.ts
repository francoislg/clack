import { describe, expect, it } from "vitest";
import { GOOGLE_DOC_MIME_TYPE } from "../constants.js";
import { classifyMimeType, describeMimeType, readingOf, typeClause } from "./driveFileTypes.js";

describe("readingOf", () => {
  it.each([
    [GOOGLE_DOC_MIME_TYPE, "doc"],
    ["application/vnd.google-apps.presentation", "slides"],
    ["application/pdf", "download"],
    ["image/png", "download"],
    ["image/jpeg", "download"],
    ["image/gif", "download"],
    ["image/webp", "download"],
    ["text/plain", "download"],
    ["text/csv", "download"],
    ["application/json", "download"],
    ["application/vnd.google-apps.spreadsheet", "none"],
    ["image/svg+xml", "none"],
    ["application/zip", "none"],
    [undefined, "none"],
  ] as const)("reads %s as %s", (mime, reading) => {
    expect(readingOf(mime)).toBe(reading);
  });
});

describe("driveFileTypes", () => {
  it.each([
    ["doc", GOOGLE_DOC_MIME_TYPE, "a Google Doc"],
    ["sheet", "application/vnd.google-apps.spreadsheet", "a Google Sheet"],
    ["slides", "application/vnd.google-apps.presentation", "a Google Slides presentation"],
    ["form", "application/vnd.google-apps.form", "a Google Form"],
    ["pdf", "application/pdf", "a PDF"],
    ["folder", "application/vnd.google-apps.folder", "a folder"],
  ] as const)("maps %s to its MIME type and label", (type, mime, label) => {
    expect(typeClause([type])).toBe(`mimeType = '${mime}'`);
    expect(classifyMimeType(mime)).toBe(type);
    expect(describeMimeType(mime)).toBe(label);
  });

  it("matches any image MIME type", () => {
    expect(typeClause(["image"])).toBe("mimeType contains 'image/'");
    expect(classifyMimeType("image/png")).toBe("image");
    expect(describeMimeType("image/jpeg")).toBe("an image");
  });

  it("ORs several types in table order, deduped", () => {
    expect(typeClause(["image", "doc", "pdf", "doc"])).toBe(
      `(mimeType = '${GOOGLE_DOC_MIME_TYPE}' or mimeType = 'application/pdf' or mimeType contains 'image/')`,
    );
  });

  it("classifies an unknown MIME type as other", () => {
    expect(classifyMimeType("text/plain")).toBe("other");
    expect(describeMimeType("text/plain")).toBe("a file of type text/plain");
  });

  it("classifies a missing MIME type as other", () => {
    expect(classifyMimeType(undefined)).toBe("other");
    expect(describeMimeType(undefined)).toBe("a file of type unknown");
  });
});
