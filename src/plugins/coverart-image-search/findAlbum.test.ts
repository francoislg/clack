import { describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createFindAlbumTool, type FindAlbumDeps } from "./findAlbum.js";
import {
  frontCoverUrl,
  type CoverWidth,
  type ReleaseGroup,
  type SourceError,
} from "./musicbrainz.js";

function searchOk(releaseGroups: ReleaseGroup[]): { ok: true; releaseGroups: ReleaseGroup[] } {
  return { ok: true, releaseGroups };
}

const DARK_SIDE: ReleaseGroup = {
  id: "abc",
  title: "The Dark Side of the Moon",
  "artist-credit": [{ name: "Pink Floyd" }],
};

function makeDeps(overrides: Partial<FindAlbumDeps> = {}): FindAlbumDeps {
  return {
    searchReleaseGroups: async () => searchOk([DARK_SIDE]),
    fetchFrontCover: async (mbid, width) => ({ ok: true, coverUrl: frontCoverUrl(mbid, width) }),
    fetchImageBytes: async () => ({ ok: true, data: "QUJD", mimeType: "image/jpeg" }),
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

async function run(
  deps: FindAlbumDeps,
  args: { artist?: string; album?: string; vague_query?: string; width?: CoverWidth },
) {
  const { artist, album, vague_query, width } = args;
  const result = await createFindAlbumTool(deps).handler({ artist, album, vague_query, width }, {});
  const textBlock = result.content.find(isTextBlock);
  const parsed = textBlock ? JSON.parse(textBlock.text) : undefined;
  return { result, parsed };
}

describe("find_album tool", () => {
  it("returns a data-mode image block + metadata for the top release-group", async () => {
    const { result, parsed } = await run(makeDeps(), {
      artist: "Pink Floyd",
      album: "The Dark Side of the Moon",
    });
    const imageBlock = result.content.find((b) => b.type === "image");
    assert.ok(imageBlock);
    assert.equal(parsed.source, "coverart");
    assert.equal(parsed.subjectId, "coverart:rg-abc");
    assert.equal(parsed.title, "Pink Floyd – The Dark Side of the Moon");
    assert.equal(parsed.imageUrl, frontCoverUrl("abc"));
    assert.equal(parsed.license, "unknown");
    assert.equal(parsed.attribution, "via Cover Art Archive");
    assert.equal(parsed.format, "data");
  });

  it("advances to the 2nd candidate when the top release-group has no cover", async () => {
    const noCover: SourceError = { kind: "notFound", message: "404" };
    const deps = makeDeps({
      searchReleaseGroups: async () =>
        searchOk([
          { id: "a", title: "First" },
          { id: "b", title: "Second", "artist-credit": [{ name: "Band" }] },
        ]),
      fetchFrontCover: async (mbid) =>
        mbid === "a" ? noCover : { ok: true, coverUrl: frontCoverUrl(mbid) },
    });
    const { parsed } = await run(deps, { vague_query: "X" });
    assert.equal(parsed.subjectId, "coverart:rg-b");
    assert.equal(parsed.title, "Band – Second");
  });

  it("returns notFound when the first 3 candidates all lack covers", async () => {
    const noCover: SourceError = { kind: "notFound", message: "404" };
    const fetchFrontCover = vi.fn(async () => noCover);
    const deps = makeDeps({
      searchReleaseGroups: async () =>
        searchOk([{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]),
      fetchFrontCover,
    });
    const { result, parsed } = await run(deps, { vague_query: "X" });
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "notFound");
    assert.equal(fetchFrontCover.mock.calls.length, 3);
  });

  it("returns notFound when MusicBrainz has zero results", async () => {
    const { result, parsed } = await run(
      makeDeps({ searchReleaseGroups: async () => searchOk([]) }),
      { vague_query: "X" },
    );
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "notFound");
  });

  it("falls back to the release-group title when there is no artist credit", async () => {
    const deps = makeDeps({
      searchReleaseGroups: async () => searchOk([{ id: "a", title: "Untitled" }]),
    });
    const { parsed } = await run(deps, { vague_query: "Untitled" });
    assert.equal(parsed.title, "Untitled");
  });

  it("uses only the first artist-credit name for multi-artist albums", async () => {
    const deps = makeDeps({
      searchReleaseGroups: async () =>
        searchOk([
          {
            id: "a",
            title: "Under Pressure",
            "artist-credit": [{ name: "Queen" }, { name: "David Bowie" }],
          },
        ]),
    });
    const { parsed } = await run(deps, { vague_query: "Under Pressure" });
    assert.equal(parsed.title, "Queen – Under Pressure");
  });

  it("rejects an empty query without hitting the network", async () => {
    const searchReleaseGroups = vi.fn(async () => searchOk([DARK_SIDE]));
    const { result, parsed } = await run(makeDeps({ searchReleaseGroups }), { vague_query: "   " });
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "notFound");
    assert.equal(searchReleaseGroups.mock.calls.length, 0);
  });

  it("rejects an oversized query", async () => {
    const { result, parsed } = await run(makeDeps(), { vague_query: "a".repeat(201) });
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "notFound");
  });

  it("passes through a search error", async () => {
    const err: SourceError = { kind: "rateLimit", message: "429" };
    const { result, parsed } = await run(makeDeps({ searchReleaseGroups: async () => err }), {
      vague_query: "X",
    });
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "rateLimit");
  });

  it("aborts on a non-notFound CAA error instead of advancing", async () => {
    const err: SourceError = { kind: "network", message: "CAA down" };
    const fetchFrontCover = vi.fn(async () => err);
    const deps = makeDeps({
      searchReleaseGroups: async () => searchOk([{ id: "a" }, { id: "b" }]),
      fetchFrontCover,
    });
    const { result, parsed } = await run(deps, { vague_query: "X" });
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "network");
    assert.equal(fetchFrontCover.mock.calls.length, 1);
  });

  it("passes through a byte-download error", async () => {
    const err: SourceError = { kind: "unsupportedFormat", message: "too big" };
    const { result, parsed } = await run(makeDeps({ fetchImageBytes: async () => err }), {
      vague_query: "X",
    });
    assert.equal(result.isError, true);
    assert.equal(parsed.kind, "unsupportedFormat");
  });

  it("performs fresh round-trips on every call — no caching", async () => {
    const searchReleaseGroups = vi.fn(async () => searchOk([DARK_SIDE]));
    const fetchFrontCover = vi.fn(async (mbid: string) => ({
      ok: true as const,
      coverUrl: frontCoverUrl(mbid),
    }));
    const fetchImageBytes = vi.fn(async () => ({
      ok: true as const,
      data: "QUJD",
      mimeType: "image/jpeg",
    }));
    const deps = makeDeps({ searchReleaseGroups, fetchFrontCover, fetchImageBytes });
    await run(deps, { vague_query: "Pink Floyd" });
    await run(deps, { vague_query: "Pink Floyd" });
    assert.equal(searchReleaseGroups.mock.calls.length, 2);
    assert.equal(fetchFrontCover.mock.calls.length, 2);
    assert.equal(fetchImageBytes.mock.calls.length, 2);
  });

  describe("width", () => {
    const FRONT_250 = "https://coverartarchive.org/release-group/abc/front-250";

    function coverSpy(coverUrl: string) {
      return vi.fn<FindAlbumDeps["fetchFrontCover"]>(async () => ({ ok: true, coverUrl }));
    }

    it("passes the requested width to fetchFrontCover and returns its URL", async () => {
      const fetchFrontCover = coverSpy(FRONT_250);
      const musicBrainzDeps = {};
      const { parsed } = await run(makeDeps({ fetchFrontCover, musicBrainzDeps }), {
        album: "The Dark Side of the Moon",
        width: 250,
      });
      expect(fetchFrontCover).toHaveBeenCalledWith("abc", 250, musicBrainzDeps);
      assert.equal(parsed.imageUrl, FRONT_250);
    });

    it("passes an undefined width when none is given", async () => {
      const fetchFrontCover = coverSpy(frontCoverUrl("abc"));
      await run(makeDeps({ fetchFrontCover }), { album: "The Dark Side of the Moon" });
      expect(fetchFrontCover).toHaveBeenCalledWith("abc", undefined, undefined);
    });

    it("passes the width to every candidate it tries", async () => {
      const noCover: SourceError = { kind: "notFound", message: "404" };
      const fetchFrontCover = vi.fn<FindAlbumDeps["fetchFrontCover"]>(async () => noCover);
      const deps = makeDeps({
        searchReleaseGroups: async () => searchOk([{ id: "a" }, { id: "b" }, { id: "c" }]),
        fetchFrontCover,
      });
      await run(deps, { vague_query: "X", width: 250 });
      expect(fetchFrontCover.mock.calls.map(([mbid, width]) => [mbid, width])).toEqual([
        ["a", 250],
        ["b", 250],
        ["c", 250],
      ]);
    });

    it("keeps the same subjectId whatever the width", async () => {
      const withWidth = await run(makeDeps({ fetchFrontCover: coverSpy(FRONT_250) }), {
        album: "The Dark Side of the Moon",
        width: 250,
      });
      const withoutWidth = await run(makeDeps(), { album: "The Dark Side of the Moon" });
      assert.equal(withWidth.parsed.subjectId, withoutWidth.parsed.subjectId);
    });
  });

  describe("subject arguments", () => {
    function searchSpy() {
      return vi.fn<FindAlbumDeps["searchReleaseGroups"]>(async () => searchOk([DARK_SIDE]));
    }

    it("passes artist and album as a fielded search", async () => {
      const searchReleaseGroups = searchSpy();
      await run(makeDeps({ searchReleaseGroups }), { artist: "Nirvana", album: "Nevermind" });
      assert.deepEqual(searchReleaseGroups.mock.calls[0][0], {
        album: "Nevermind",
        artist: "Nirvana",
      });
    });

    it("passes album alone with no artist key", async () => {
      const searchReleaseGroups = searchSpy();
      await run(makeDeps({ searchReleaseGroups }), { album: "Nevermind" });
      assert.deepEqual(searchReleaseGroups.mock.calls[0][0], { album: "Nevermind" });
    });

    it("prefers album over vague_query when both are set", async () => {
      const searchReleaseGroups = searchSpy();
      await run(makeDeps({ searchReleaseGroups }), {
        album: "Nevermind",
        vague_query: "Nirvana Nevermind",
      });
      assert.deepEqual(searchReleaseGroups.mock.calls[0][0], { album: "Nevermind" });
    });

    it("falls through to vague_query when album is blank", async () => {
      const searchReleaseGroups = searchSpy();
      await run(makeDeps({ searchReleaseGroups }), {
        album: "   ",
        vague_query: "Nirvana Nevermind",
      });
      assert.deepEqual(searchReleaseGroups.mock.calls[0][0], { query: "Nirvana Nevermind" });
    });

    it("names vague_query in its validation error", async () => {
      const { parsed } = await run(makeDeps(), { vague_query: "  " });
      assert.equal(parsed.message, "vague_query is empty");
    });

    it("returns notFound without searching when neither album nor vague_query is set", async () => {
      const searchReleaseGroups = searchSpy();
      const { result, parsed } = await run(makeDeps({ searchReleaseGroups }), {
        artist: "Nirvana",
      });
      assert.equal(result.isError, true);
      assert.equal(parsed.kind, "notFound");
      assert.equal(searchReleaseGroups.mock.calls.length, 0);
    });

    it("rejects an oversized album", async () => {
      const searchReleaseGroups = searchSpy();
      const { result, parsed } = await run(makeDeps({ searchReleaseGroups }), {
        album: "a".repeat(201),
      });
      assert.equal(result.isError, true);
      assert.equal(parsed.kind, "notFound");
      assert.match(parsed.message, /^album /);
      assert.equal(searchReleaseGroups.mock.calls.length, 0);
    });

    it("does not fall back to vague_query when album fails validation", async () => {
      const searchReleaseGroups = searchSpy();
      const { result, parsed } = await run(makeDeps({ searchReleaseGroups }), {
        album: "a".repeat(201),
        vague_query: "Pink Floyd Dark Side of the Moon",
      });
      assert.equal(result.isError, true);
      assert.equal(parsed.kind, "notFound");
      assert.equal(searchReleaseGroups.mock.calls.length, 0);
    });

    it("rejects an oversized artist", async () => {
      const searchReleaseGroups = searchSpy();
      const { result, parsed } = await run(makeDeps({ searchReleaseGroups }), {
        artist: "a".repeat(201),
        album: "Nevermind",
      });
      assert.equal(result.isError, true);
      assert.equal(parsed.kind, "notFound");
      assert.match(parsed.message, /^artist /);
      assert.equal(searchReleaseGroups.mock.calls.length, 0);
    });

    it("passes trimmed values", async () => {
      const searchReleaseGroups = searchSpy();
      await run(makeDeps({ searchReleaseGroups }), { artist: " Nirvana  ", album: "  Nevermind " });
      assert.deepEqual(searchReleaseGroups.mock.calls[0][0], {
        album: "Nevermind",
        artist: "Nirvana",
      });
    });
  });
});
