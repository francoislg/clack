import { describe, it, expect, vi, beforeEach } from "vitest";
import { createBackdropTool, splitTrailingYear, type BackdropToolDeps } from "./backdropTool.js";
import type { TmdbMovieResult } from "./tmdb.js";

describe("splitTrailingYear", () => {
  it("moves a trailing year out of the query", () => {
    expect(splitTrailingYear("Dune 2021", undefined)).toEqual({
      query: "Dune",
      filters: { year: 2021 },
    });
    expect(splitTrailingYear("Dune (1984)", undefined)).toEqual({
      query: "Dune",
      filters: { year: 1984 },
    });
  });

  it("keeps the query whole when an explicit year is given", () => {
    expect(splitTrailingYear("Blade Runner 2049", 2017)).toEqual({
      query: "Blade Runner 2049",
      filters: { year: 2017 },
    });
  });

  it("leaves a title ending in an implausible year or no year alone", () => {
    expect(splitTrailingYear("Area 9999", undefined)).toEqual({ query: "Area 9999", filters: {} });
    expect(splitTrailingYear("Fight Club", undefined)).toEqual({
      query: "Fight Club",
      filters: {},
    });
    expect(splitTrailingYear("1917", undefined)).toEqual({ query: "1917", filters: {} });
  });
});

type MovieDeps = BackdropToolDeps<TmdbMovieResult>;
type ToolArgs = Parameters<ReturnType<typeof createBackdropTool<TmdbMovieResult>>["handler"]>[0];

function createTool(deps: MovieDeps) {
  return createBackdropTool<TmdbMovieResult>(
    {
      toolName: "find_movie",
      description: "d",
      titleSchemaDescription: "t",
      yearSchemaDescription: "y",
      kind: "movie",
      subjectIdPrefix: "tmdb:m-",
      titleOf: (result) => result.title,
    },
    deps,
  );
}

interface TextBlock {
  type: "text";
  text: string;
}
function isTextBlock(block: { type: string }): block is TextBlock {
  return block.type === "text";
}

describe("createBackdropTool width", () => {
  let deps: {
    loadToken: MovieDeps["loadToken"];
    search: ReturnType<typeof vi.fn<MovieDeps["search"]>>;
    fetchImages: ReturnType<typeof vi.fn<MovieDeps["fetchImages"]>>;
    fetchImageBytes: ReturnType<typeof vi.fn<MovieDeps["fetchImageBytes"]>>;
  };

  beforeEach(() => {
    deps = {
      loadToken: () => "tok",
      search: vi
        .fn<MovieDeps["search"]>()
        .mockResolvedValue({ ok: true, results: [{ id: 550, title: "Fight Club" }] }),
      fetchImages: vi
        .fn<MovieDeps["fetchImages"]>()
        .mockResolvedValue({ ok: true, images: [{ file_path: "/p.jpg", vote_average: 7 }] }),
      fetchImageBytes: vi
        .fn<MovieDeps["fetchImageBytes"]>()
        .mockResolvedValue({ ok: true, data: "QUJD", mimeType: "image/jpeg" }),
    };
  });

  async function run(options: Partial<ToolArgs>) {
    const args: ToolArgs = {
      title: "Fight Club",
      year: undefined,
      type: "still",
      index: 1,
      width: undefined,
      ...options,
    };
    const r = await createTool(deps).handler(args, {});
    const textBlock = r.content.find(isTextBlock);
    return { result: r, parsed: textBlock ? JSON.parse(textBlock.text) : undefined };
  }

  it("downloads the image at the asked width", async () => {
    const { parsed } = await run({ type: "poster", width: 185 });
    expect(deps.fetchImageBytes).toHaveBeenCalledWith(
      "https://image.tmdb.org/t/p/w185/p.jpg",
      "tok",
      undefined,
    );
    expect(parsed.imageUrl).toBe("https://image.tmdb.org/t/p/w185/p.jpg");
  });

  it("refuses a width the type does not accept without searching", async () => {
    const { result: r, parsed } = await run({ type: "still", width: 342 });
    expect(r.isError).toBe(true);
    expect(parsed.kind).toBe("notFound");
    expect(parsed.message).toContain("300, 780, 1280");
    expect(deps.search).not.toHaveBeenCalled();
  });

  it("keeps the same subjectId whatever the width", async () => {
    const sized = await run({ width: 300 });
    const unsized = await run({});
    expect(sized.parsed.subjectId).toBe("tmdb:m-550");
    expect(unsized.parsed.subjectId).toBe(sized.parsed.subjectId);
  });
});
