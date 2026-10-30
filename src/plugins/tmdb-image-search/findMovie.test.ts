import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { createFindMovieTool, type FindMovieDeps } from "./findMovie.js";
import type { SourceError, TmdbMovieResult } from "./tmdb.js";

function movie(id: number, title?: string, backdropPath?: string | null): TmdbMovieResult {
  return { id, title, backdrop_path: backdropPath ?? null };
}

function makeDeps(overrides: Partial<FindMovieDeps> = {}): FindMovieDeps {
  return {
    loadToken: () => "tok",
    search: async () => ({ ok: true, results: [movie(550, "Fight Club")] }),
    fetchImages: async () => ({
      ok: true,
      images: [
        { file_path: "/a.jpg", vote_average: 5.2 },
        { file_path: "/b.jpg", vote_average: 7.8 },
      ],
    }),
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

type MovieArgs = Parameters<ReturnType<typeof createFindMovieTool>["handler"]>[0];

async function run(deps: FindMovieDeps, title: string, options: Partial<MovieArgs> = {}) {
  const args: MovieArgs = {
    title,
    year: undefined,
    type: "still",
    index: 1,
    width: undefined,
    ...options,
  };
  const r = await createFindMovieTool(deps).handler(args, {});
  const textBlock = r.content.find(isTextBlock);
  const parsed = textBlock ? JSON.parse(textBlock.text) : undefined;
  return { result: r, parsed };
}

describe("find_movie tool", () => {
  it("returns a data-mode image block + metadata with a tmdb:m- subjectId at w780", async () => {
    const { result: r, parsed } = await run(makeDeps(), "Fight Club");
    assert.ok(r.content.find((b) => b.type === "image"));
    assert.equal(parsed.source, "tmdb");
    assert.equal(parsed.subjectId, "tmdb:m-550");
    assert.equal(parsed.title, "Fight Club");
    assert.equal(parsed.imageUrl, "https://image.tmdb.org/t/p/w780/b.jpg");
    assert.equal(parsed.license, "CC BY-NC 4.0");
    assert.equal(parsed.attribution, "Data and images via TMDB (themoviedb.org)");
    assert.equal(parsed.format, "data");
  });

  it("searches with the year filter, split off the query or given explicitly", async () => {
    const search = vi.fn<FindMovieDeps["search"]>().mockResolvedValue({
      ok: true,
      results: [movie(438631, "Dune")],
    });
    await run(makeDeps({ search }), "Dune 2021");
    await run(makeDeps({ search }), "Dune", { year: 1984 });
    expect(search).toHaveBeenNthCalledWith(1, "Dune", "tok", undefined, { year: 2021 });
    expect(search).toHaveBeenNthCalledWith(2, "Dune", "tok", undefined, { year: 1984 });
  });

  it("retries the whole query when the split-off year finds nothing", async () => {
    const search = vi
      .fn<FindMovieDeps["search"]>()
      .mockResolvedValueOnce({ ok: true, results: [] })
      .mockResolvedValueOnce({ ok: true, results: [movie(335984, "Blade Runner 2049")] });
    const { parsed } = await run(makeDeps({ search }), "Blade Runner 2049");
    expect(search).toHaveBeenNthCalledWith(1, "Blade Runner", "tok", undefined, { year: 2049 });
    expect(search).toHaveBeenNthCalledWith(2, "Blade Runner 2049", "tok", undefined, {});
    expect(parsed.subjectId).toBe("tmdb:m-335984");
  });

  it("returns the index-th best poster at w780 when asked for type poster", async () => {
    const fetchImages = vi.fn<FindMovieDeps["fetchImages"]>().mockResolvedValue({
      ok: true,
      images: [
        { file_path: "/p1.jpg", vote_average: 9 },
        { file_path: "/p2.jpg", vote_average: 8 },
      ],
    });
    const { parsed } = await run(makeDeps({ fetchImages }), "Fight Club", {
      type: "poster",
      index: 2,
    });
    expect(fetchImages).toHaveBeenCalledWith("movie", 550, "poster", "tok", undefined);
    expect(parsed.imageUrl).toBe("https://image.tmdb.org/t/p/w780/p2.jpg");
  });

  it("returns a logo at w500", async () => {
    const deps = makeDeps({
      fetchImages: async () => ({ ok: true, images: [{ file_path: "/l.png", vote_average: 5 }] }),
    });
    const { parsed } = await run(deps, "Fight Club", { type: "logo" });
    expect(parsed.imageUrl).toBe("https://image.tmdb.org/t/p/w500/l.png");
  });

  it("says how many images a title has when the index is past them", async () => {
    const { result: r, parsed } = await run(makeDeps(), "Fight Club", { index: 3 });
    expect(r.isError).toBe(true);
    expect(parsed.kind).toBe("notFound");
    expect(parsed.message).toContain("has only 2 still image(s)");
  });

  it("never uses the search backdrop_path for a poster or a later index", async () => {
    const deps = makeDeps({
      search: async () => ({ ok: true, results: [movie(3, "Fallback", "/c.jpg")] }),
      fetchImages: async () => ({ ok: true, images: [] }),
    });
    const poster = await run(deps, "q", { type: "poster" });
    const second = await run(deps, "q", { index: 2 });
    expect(poster.parsed.kind).toBe("notFound");
    expect(second.parsed.kind).toBe("notFound");
  });

  it("selects the highest-vote backdrop", async () => {
    const { parsed } = await run(makeDeps(), "Fight Club");
    assert.equal(parsed.imageUrl, "https://image.tmdb.org/t/p/w780/b.jpg");
  });

  it("advances to the second candidate when the first yields no backdrop", async () => {
    const calls: number[] = [];
    const deps = makeDeps({
      search: async () => ({ ok: true, results: [movie(1, "Dry"), movie(2, "Wet")] }),
      fetchImages: async (_kind, id) => {
        calls.push(id);
        return id === 2
          ? { ok: true, images: [{ file_path: "/w.jpg", vote_average: 1 }] }
          : { ok: true, images: [] };
      },
    });
    const { parsed } = await run(deps, "q");
    assert.deepEqual(calls, [1, 2]);
    assert.equal(parsed.subjectId, "tmdb:m-2");
    assert.equal(parsed.title, "Wet");
  });

  it("uses the search backdrop_path when /images is empty", async () => {
    const deps = makeDeps({
      search: async () => ({ ok: true, results: [movie(3, "Fallback", "/c.jpg")] }),
      fetchImages: async () => ({ ok: true, images: [] }),
    });
    const { parsed } = await run(deps, "q");
    assert.equal(parsed.imageUrl, "https://image.tmdb.org/t/p/w780/c.jpg");
  });

  it("returns notFound (never a poster) when no candidate yields a backdrop", async () => {
    const deps = makeDeps({
      search: async () => ({
        ok: true,
        results: [movie(1, "PosterOnly"), movie(2, "PosterOnly2")],
      }),
      fetchImages: async () => ({ ok: true, images: [] }),
    });
    const { result: r, parsed } = await run(deps, "q");
    assert.equal(r.isError, true);
    assert.equal(parsed.kind, "notFound");
  });

  it("attempts the /images hop on at most the first 3 candidates", async () => {
    const calls: number[] = [];
    const deps = makeDeps({
      search: async () => ({
        ok: true,
        results: [movie(1), movie(2), movie(3), movie(4, "HasArt")],
      }),
      fetchImages: async (_kind, id) => {
        calls.push(id);
        return { ok: true, images: [] };
      },
    });
    const { parsed } = await run(deps, "q");
    assert.deepEqual(calls, [1, 2, 3]);
    assert.equal(parsed.kind, "notFound");
  });

  it("returns notFound on zero search results", async () => {
    const deps = makeDeps({ search: async () => ({ ok: true, results: [] }) });
    const { parsed } = await run(deps, "q");
    assert.equal(parsed.kind, "notFound");
  });

  it("returns keyMissing naming TMDB_READ_TOKEN without any HTTP request", async () => {
    let searched = false;
    const deps = makeDeps({
      loadToken: () => null,
      search: async () => {
        searched = true;
        return { kind: "network", message: "x" };
      },
    });
    const { result: r, parsed } = await run(deps, "q");
    assert.equal(r.isError, true);
    assert.equal(parsed.kind, "keyMissing");
    assert.match(parsed.message, /TMDB_READ_TOKEN/);
    assert.ok(parsed.message.includes("<secure>/plugins/tmdb-image-search/.env"));
    assert.equal(searched, false);
  });

  it("rejects an empty and a whitespace-only title", async () => {
    const empty = await run(makeDeps(), "");
    assert.equal(empty.result.isError, true);
    assert.equal(empty.parsed.kind, "notFound");
    assert.equal(empty.parsed.message, "title is empty");
    const blank = await run(makeDeps(), "   ");
    assert.equal(blank.result.isError, true);
    assert.equal(blank.parsed.kind, "notFound");
  });

  it("rejects an oversized title", async () => {
    const { result: r, parsed } = await run(makeDeps(), "a".repeat(201));
    assert.equal(r.isError, true);
    assert.equal(parsed.kind, "notFound");
  });

  it("passes through a search error", async () => {
    const err: SourceError = { kind: "rateLimit", message: "429" };
    const { parsed } = await run(makeDeps({ search: async () => err }), "q");
    assert.equal(parsed.kind, "rateLimit");
  });

  it("passes through an /images error", async () => {
    const deps = makeDeps({
      fetchImages: async () => ({ kind: "network", message: "500" }),
    });
    const { result: r, parsed } = await run(deps, "q");
    assert.equal(r.isError, true);
    assert.equal(parsed.kind, "network");
  });

  it("passes through a CDN download error", async () => {
    const deps = makeDeps({
      fetchImageBytes: async () => ({ kind: "tooLarge", message: "big" }),
    });
    const { result: r, parsed } = await run(deps, "q");
    assert.equal(r.isError, true);
    assert.equal(parsed.kind, "tooLarge");
  });
});
