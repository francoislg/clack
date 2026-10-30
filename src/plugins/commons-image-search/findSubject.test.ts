import { describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createFindSubjectTool, type FindSubjectDeps } from "./findSubject.js";
import type { PageSummary, SourceError } from "./wikimedia.js";

const PNG_THUMB =
  "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e8/Flag.svg/320px-Flag.svg.png";

function summaryOk(summary: PageSummary): { ok: true; summary: PageSummary } {
  return { ok: true, summary };
}

function makeDeps(overrides: Partial<FindSubjectDeps> = {}): FindSubjectDeps {
  return {
    fetchPageSummary: async () =>
      summaryOk({
        title: "Flag of Ecuador",
        wikibase_item: "Q243",
        thumbnail: { source: PNG_THUMB },
      }),
    fetchImageInfo: async () => ({ ok: true, license: "CC BY-SA 4.0", attribution: "Alice" }),
    fetchImageBytes: async () => ({ ok: true, data: "QUJD", mimeType: "image/png" }),
    ...overrides,
  };
}

interface TextBlock {
  type: "text";
  text: string;
}
function isTextBlock(block: { type: string }): block is TextBlock {
  return block.type === "text";
}

async function run(deps: FindSubjectDeps, wikipediaTitle: string) {
  const result = await createFindSubjectTool(deps).handler(
    { wikipedia_title: wikipediaTitle, width: undefined },
    {},
  );
  const textBlock = result.content.find(isTextBlock);
  const parsed = textBlock ? JSON.parse(textBlock.text) : undefined;
  return { result, parsed };
}

describe("find_subject tool", () => {
  it("returns a data-mode image block + metadata with a Wikidata subjectId", async () => {
    const { result, parsed } = await run(makeDeps(), "Flag of Ecuador");
    const imageBlock = result.content.find((b) => b.type === "image");
    assert.ok(imageBlock);
    assert.equal(parsed.subjectId, "wikidata:Q243");
    assert.equal(parsed.title, "Flag of Ecuador");
    assert.equal(parsed.imageUrl, PNG_THUMB);
    assert.equal(parsed.format, "data");
    assert.equal(parsed.source, "commons");
    assert.equal(parsed.license, "CC BY-SA 4.0");
    assert.equal(parsed.attribution, "Alice");
  });

  it("falls back to a wikipedia: slug when wikibase_item is absent", async () => {
    const deps = makeDeps({
      fetchPageSummary: async () =>
        summaryOk({ title: "Some Stub Article", thumbnail: { source: PNG_THUMB } }),
    });
    const { parsed } = await run(deps, "Some Stub Article");
    assert.equal(parsed.subjectId, "wikipedia:Some_Stub_Article");
  });

  it("returns the PNG thumbnail even when the master is SVG", async () => {
    const deps = makeDeps({
      fetchPageSummary: async () =>
        summaryOk({
          title: "Flag of Ecuador",
          wikibase_item: "Q243",
          thumbnail: { source: PNG_THUMB },
          originalimage: { source: "https://x/Flag_of_Ecuador.svg" },
        }),
    });
    const { parsed } = await run(deps, "Flag of Ecuador");
    assert.ok(parsed.imageUrl.endsWith(".png"));
  });

  it("rejects an empty title with notFound", async () => {
    const { result, parsed } = await run(makeDeps(), "   ");
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "notFound");
    assert.equal(parsed.message, "wikipedia_title is empty");
  });

  it("rejects an oversized title", async () => {
    const { result } = await run(makeDeps(), "a".repeat(201));
    assert.equal(result.isError, true);
  });

  it("passes through a notFound from the page summary", async () => {
    const err: SourceError = { kind: "notFound", message: "404" };
    const { result, parsed } = await run(makeDeps({ fetchPageSummary: async () => err }), "X");
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "notFound");
  });

  it("passes through a rateLimit from the page summary", async () => {
    const err: SourceError = { kind: "rateLimit", message: "429" };
    const { parsed } = await run(makeDeps({ fetchPageSummary: async () => err }), "X");
    assert.equal(parsed.kind, "rateLimit");
  });

  it("returns unknown when the summary has no thumbnail.source", async () => {
    const deps = makeDeps({
      fetchPageSummary: async () => summaryOk({ title: "No Image", wikibase_item: "Q1" }),
    });
    const { parsed } = await run(deps, "No Image");
    assert.equal(parsed.kind, "unknown");
  });

  it("returns unsupportedFormat when thumbnail.source is itself an SVG, without downloading", async () => {
    let bytesCalled = false;
    const deps = makeDeps({
      fetchPageSummary: async () =>
        summaryOk({ title: "X", thumbnail: { source: "https://x/Foo.svg" } }),
      fetchImageBytes: async () => {
        bytesCalled = true;
        return { ok: true, data: "x", mimeType: "image/png" };
      },
    });
    const { parsed } = await run(deps, "X");
    assert.equal(parsed.kind, "unsupportedFormat");
    assert.equal(bytesCalled, false);
  });

  it("degrades to default license/attribution when imageinfo fails", async () => {
    const deps = makeDeps({
      fetchImageInfo: async () => ({ kind: "network", message: "down" }),
    });
    const { result, parsed } = await run(deps, "Flag of Ecuador");
    assert.notEqual(result.isError, true);
    assert.equal(parsed.license, "unknown");
    assert.equal(parsed.attribution, "via Wikimedia Commons");
  });

  it("passes through a failure to download the thumbnail bytes", async () => {
    const deps = makeDeps({
      fetchImageBytes: async () => ({ kind: "network", message: "timeout" }),
    });
    const { result, parsed } = await run(deps, "Flag of Ecuador");
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "network");
  });

  describe("width", () => {
    const TOWER_THUMB =
      "https://upload.wikimedia.org/wikipedia/commons/thumb/8/85/Tower.jpg/330px-Tower.jpg";
    const TOWER_250 =
      "https://upload.wikimedia.org/wikipedia/commons/thumb/8/85/Tower.jpg/250px-Tower.jpg";

    function towerDeps(thumbnailSource: string) {
      const fetchImageBytes = vi.fn<FindSubjectDeps["fetchImageBytes"]>();
      fetchImageBytes.mockResolvedValue({ ok: true, data: "QUJD", mimeType: "image/jpeg" });
      const fetchImageInfo = vi.fn<FindSubjectDeps["fetchImageInfo"]>();
      fetchImageInfo.mockResolvedValue({ ok: true, license: "CC0", attribution: "Bob" });
      const deps = makeDeps({
        fetchPageSummary: async () =>
          summaryOk({
            title: "Tower",
            wikibase_item: "Q9",
            thumbnail: { source: thumbnailSource },
          }),
        fetchImageBytes,
        fetchImageInfo,
      });
      return { deps, fetchImageBytes, fetchImageInfo };
    }

    async function runWithWidth(deps: FindSubjectDeps, width?: 250) {
      const result = await createFindSubjectTool(deps).handler(
        { wikipedia_title: "Tower", width },
        {},
      );
      const textBlock = result.content.find(isTextBlock);
      const parsed = textBlock ? JSON.parse(textBlock.text) : undefined;
      return { result, parsed };
    }

    it("downloads the rewritten URL, returns it as imageUrl, and looks up the same file", async () => {
      const resized = towerDeps(TOWER_THUMB);
      const { parsed } = await runWithWidth(resized.deps, 250);
      expect(resized.fetchImageBytes).toHaveBeenCalledWith(TOWER_250, undefined);
      expect(parsed.imageUrl).toBe(TOWER_250);

      const unresized = towerDeps(TOWER_THUMB);
      await runWithWidth(unresized.deps);
      expect(unresized.fetchImageBytes).toHaveBeenCalledWith(TOWER_THUMB, undefined);
      expect(resized.fetchImageInfo.mock.calls[0]?.[0]).toBe("Tower.jpg");
      expect(unresized.fetchImageInfo.mock.calls[0]?.[0]).toBe("Tower.jpg");
    });

    it("returns notFound without downloading when the thumbnail has no width step", async () => {
      const { deps, fetchImageBytes } = towerDeps(
        "https://upload.wikimedia.org/wikipedia/commons/8/85/Tower.jpg",
      );
      const { result, parsed } = await runWithWidth(deps, 250);
      expect(result.isError).toBe(true);
      expect(parsed.kind).toBe("notFound");
      expect(fetchImageBytes).not.toHaveBeenCalled();
    });

    it("yields the same subjectId with and without width", async () => {
      const withWidth = await runWithWidth(towerDeps(TOWER_THUMB).deps, 250);
      const withoutWidth = await runWithWidth(towerDeps(TOWER_THUMB).deps);
      expect(withWidth.parsed.subjectId).toBe("wikidata:Q9");
      expect(withoutWidth.parsed.subjectId).toBe(withWidth.parsed.subjectId);
    });
  });
});
