import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import {
  loadTmdbReadToken,
  searchMovies,
  searchTv,
  searchPerson,
  fetchImages,
  rankImages,
  cdnUrl,
  fetchImageBytes,
  resolveImageSize,
  TMDB_WIDTHS,
  type TmdbDeps,
} from "./tmdb.js";
import type { ClackSdkSecrets } from "../../plugins-sdk/sdk.js";

interface MockResponseSpec {
  status?: number;
  json?: unknown;
  text?: string;
  bytes?: Uint8Array;
  contentType?: string;
  throws?: boolean;
}

interface CapturedRequest {
  url: string;
  headers: { [name: string]: string };
}

function buildFetch(responses: MockResponseSpec[], captured: CapturedRequest[] = []): typeof fetch {
  let i = 0;
  const fetchFn: typeof fetch = async (input, init) => {
    captured.push({
      url: String(input),
      headers: { ...((init?.headers ?? {}) as { [name: string]: string }) },
    });
    const spec = responses[Math.min(i, responses.length - 1)];
    i++;
    if (spec.throws) throw new Error("aborted");
    const headers: { [k: string]: string } = {};
    if (spec.contentType) headers["content-type"] = spec.contentType;
    const body =
      spec.bytes !== undefined
        ? spec.bytes
        : spec.text !== undefined
          ? spec.text
          : spec.json !== undefined
            ? JSON.stringify(spec.json)
            : "";
    return new Response(body, { status: spec.status ?? 200, headers });
  };
  return fetchFn;
}

const fastDeps = (fetchImpl: typeof fetch): TmdbDeps => ({
  fetchImpl,
  sleep: async () => {},
  random: () => 0,
});

describe("loadTmdbReadToken", () => {
  it("returns the token when present", () => {
    const getSecret = vi.fn<ClackSdkSecrets["get"]>().mockReturnValue("tok");
    assert.equal(loadTmdbReadToken(getSecret), "tok");
    expect(getSecret).toHaveBeenCalledWith("TMDB_READ_TOKEN");
  });
  it("returns null when absent or blank", () => {
    const getSecret = vi.fn<ClackSdkSecrets["get"]>();
    assert.equal(loadTmdbReadToken(getSecret), null);
    getSecret.mockReturnValue("   ");
    assert.equal(loadTmdbReadToken(getSecret), null);
    expect(getSecret).toHaveBeenCalledWith("TMDB_READ_TOKEN");
  });
});

describe("searchMovies / searchTv / searchPerson", () => {
  it("returns the results array on a 200 and sends Bearer auth", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch(
      [{ json: { results: [{ id: 550, title: "Fight Club" }] } }],
      captured,
    );
    const r = await searchMovies("Fight Club", "tok", fastDeps(fetchImpl));
    assert.ok("ok" in r);
    assert.equal(r.results[0].id, 550);
    assert.equal(captured[0].headers.Authorization, "Bearer tok");
    assert.match(captured[0].url, /\/search\/movie\?/);
    assert.match(captured[0].url, /include_adult=false/);
    assert.doesNotMatch(captured[0].url, /api_key=/);
  });

  it("sends a year filter as primary_release_year for movies and first_air_date_year for TV", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch([{ json: { results: [] } }], captured);
    await searchMovies("Dune", "tok", fastDeps(fetchImpl), { year: 2021 });
    await searchTv("Dune", "tok", fastDeps(fetchImpl), { year: 2024 });
    await searchMovies("Dune", "tok", fastDeps(fetchImpl));
    assert.equal(new URL(captured[0].url).searchParams.get("primary_release_year"), "2021");
    assert.equal(new URL(captured[1].url).searchParams.get("first_air_date_year"), "2024");
    assert.equal(new URL(captured[2].url).searchParams.has("primary_release_year"), false);
  });

  it("hits the tv and person endpoints", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch([{ json: { results: [] } }], captured);
    await searchTv("GoT", "tok", fastDeps(fetchImpl));
    await searchPerson("Brad", "tok", fastDeps(fetchImpl));
    assert.match(captured[0].url, /\/search\/tv\?/);
    assert.match(captured[1].url, /\/search\/person\?/);
    assert.equal(captured[0].headers.Authorization, "Bearer tok");
    assert.equal(captured[1].headers.Authorization, "Bearer tok");
  });

  it("returns an empty results array as-is (zero-result handling is the tool's)", async () => {
    const fetchImpl = buildFetch([{ json: { results: [] } }]);
    const r = await searchMovies("q", "tok", fastDeps(fetchImpl));
    assert.ok("ok" in r);
    assert.equal(r.results.length, 0);
  });

  it("retries a 429 then succeeds", async () => {
    const fetchImpl = buildFetch([{ status: 429 }, { json: { results: [{ id: 1 }] } }]);
    const r = await searchMovies("q", "tok", fastDeps(fetchImpl));
    assert.ok("ok" in r);
  });

  it("returns rateLimit when the 429 retry also fails", async () => {
    const fetchImpl = buildFetch([{ status: 429 }, { status: 429 }]);
    const r = await searchMovies("q", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "rateLimit");
  });

  it("retries a 500 once then returns network", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch([{ status: 500 }, { status: 500 }], captured);
    const r = await searchMovies("q", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "network");
    assert.equal(captured.length, 2);
  });

  it("maps a thrown fetch (timeout) to network without retrying", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch([{ throws: true }], captured);
    const r = await searchMovies("q", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "network");
    assert.equal(captured.length, 1);
  });

  it("maps a missing results field to unknown", async () => {
    const fetchImpl = buildFetch([{ json: { somethingElse: true } }]);
    const r = await searchMovies("q", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "unknown");
  });

  it("maps a non-JSON 200 body to unknown", async () => {
    const fetchImpl = buildFetch([{ text: "<html>oops</html>" }]);
    const r = await searchMovies("q", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "unknown");
  });
});

describe("fetchImages", () => {
  it("requests textless stills with include_image_language=null and Bearer auth", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch(
      [{ json: { backdrops: [{ file_path: "/a.jpg", vote_average: 5 }] } }],
      captured,
    );
    const r = await fetchImages("movie", 550, "still", "tok", fastDeps(fetchImpl));
    assert.ok("ok" in r);
    assert.equal(r.images[0].file_path, "/a.jpg");
    assert.match(captured[0].url, /\/movie\/550\/images\?include_image_language=null$/);
    assert.equal(captured[0].headers.Authorization, "Bearer tok");
  });

  it("reads posters and logos in English or no language, on the tv path for tv", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch(
      [
        { json: { posters: [{ file_path: "/p.jpg" }] } },
        { json: { logos: [{ file_path: "/l.png" }] } },
      ],
      captured,
    );
    const posters = await fetchImages("tv", 1399, "poster", "tok", fastDeps(fetchImpl));
    const logos = await fetchImages("movie", 550, "logo", "tok", fastDeps(fetchImpl));
    assert.ok("ok" in posters && "ok" in logos);
    assert.equal(posters.images[0].file_path, "/p.jpg");
    assert.equal(logos.images[0].file_path, "/l.png");
    assert.match(captured[0].url, /\/tv\/1399\/images\?include_image_language=en,null$/);
    assert.match(captured[1].url, /\/movie\/550\/images\?include_image_language=en,null$/);
  });

  it("maps a missing images field to unknown", async () => {
    const fetchImpl = buildFetch([{ json: {} }]);
    const r = await fetchImages("movie", 550, "still", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "unknown");
  });

  it("retries a 500 once then returns network", async () => {
    const fetchImpl = buildFetch([{ status: 500 }, { status: 500 }]);
    const r = await fetchImages("movie", 550, "still", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "network");
  });
});

describe("rankImages", () => {
  it("orders by vote_average, ties keeping array order", () => {
    const ranked = rankImages([
      { file_path: "/a.jpg", vote_average: 7 },
      { file_path: "/b.jpg", vote_average: 7.8 },
      { file_path: "/c.jpg", vote_average: 7 },
    ]);
    assert.deepEqual(
      ranked.map((image) => image.file_path),
      ["/b.jpg", "/a.jpg", "/c.jpg"],
    );
  });

  it("drops SVG files", () => {
    const ranked = rankImages([
      { file_path: "/logo.svg", vote_average: 9 },
      { file_path: "/logo.png", vote_average: 5 },
    ]);
    assert.deepEqual(
      ranked.map((image) => image.file_path),
      ["/logo.png"],
    );
  });
});

describe("cdnUrl", () => {
  it("joins base, size and path", () => {
    assert.equal(cdnUrl("w780", "/b.jpg"), "https://image.tmdb.org/t/p/w780/b.jpg");
  });
});

describe("resolveImageSize", () => {
  it("uses each type's default size without a width", () => {
    expect(resolveImageSize("still", undefined)).toEqual({ ok: true, size: "w780" });
    expect(resolveImageSize("poster", undefined)).toEqual({ ok: true, size: "w780" });
    expect(resolveImageSize("logo", undefined)).toEqual({ ok: true, size: "w500" });
    expect(resolveImageSize("profile", undefined)).toEqual({ ok: true, size: "h632" });
  });

  it.each([
    ["still", 300],
    ["still", 780],
    ["still", 1280],
    ["poster", 92],
    ["poster", 154],
    ["poster", 185],
    ["poster", 342],
    ["poster", 500],
    ["poster", 780],
    ["logo", 92],
    ["logo", 154],
    ["logo", 185],
    ["logo", 300],
    ["logo", 500],
    ["profile", 185],
  ] as const)("maps an allowed %s width %i to w<width>", (type, width) => {
    expect(resolveImageSize(type, width)).toEqual({ ok: true, size: `w${width}` });
  });

  it("refuses a width the type does not accept, naming the allowed widths", () => {
    expect(resolveImageSize("still", 342)).toEqual({
      kind: "notFound",
      message: "width 342 is not available for a still; allowed widths: 300, 780, 1280",
    });
  });

  it.each(TMDB_WIDTHS)("accepts schema width %i for at least one image type", (width) => {
    const types = ["still", "poster", "logo", "profile"] as const;
    expect(types.some((type) => "ok" in resolveImageSize(type, width))).toBe(true);
  });
});

describe("fetchImageBytes", () => {
  it("returns base64 data + mime from the content-type header, with Bearer auth", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch(
      [{ bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" }],
      captured,
    );
    const r = await fetchImageBytes(
      "https://image.tmdb.org/t/p/w780/a.jpg",
      "tok",
      fastDeps(fetchImpl),
    );
    assert.ok("ok" in r);
    assert.equal(r.mimeType, "image/jpeg");
    assert.equal(r.data, Buffer.from([1, 2, 3]).toString("base64"));
    assert.equal(captured[0].headers.Authorization, "Bearer tok");
  });

  it("falls back to image/jpeg when Content-Type is absent", async () => {
    const fetchImpl = buildFetch([{ bytes: new Uint8Array([1]) }]);
    const r = await fetchImageBytes("https://x/a.jpg", "tok", fastDeps(fetchImpl));
    assert.ok("ok" in r);
    assert.equal(r.mimeType, "image/jpeg");
  });

  it("maps a CDN 404 to network", async () => {
    const fetchImpl = buildFetch([{ status: 404 }]);
    const r = await fetchImageBytes("https://x/a.jpg", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "network");
  });

  it("retries a CDN 500 once then returns network", async () => {
    const captured: CapturedRequest[] = [];
    const fetchImpl = buildFetch([{ status: 500 }, { status: 500 }], captured);
    const r = await fetchImageBytes("https://x/a.jpg", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "network");
    assert.equal(captured.length, 2);
  });

  it("recovers when the CDN 500 retry succeeds", async () => {
    const fetchImpl = buildFetch([
      { status: 500 },
      { bytes: new Uint8Array([1]), contentType: "image/png" },
    ]);
    const r = await fetchImageBytes("https://x/a.png", "tok", fastDeps(fetchImpl));
    assert.ok("ok" in r);
    assert.equal(r.mimeType, "image/png");
  });

  it("rejects an oversized image as tooLarge", async () => {
    const fetchImpl = buildFetch([
      { bytes: new Uint8Array(5 * 1024 * 1024 + 1), contentType: "image/jpeg" },
    ]);
    const r = await fetchImageBytes("https://x/a.jpg", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "tooLarge");
  });

  it("rejects an HTML Content-Type as unsupportedFormat", async () => {
    const fetchImpl = buildFetch([{ text: "<html/>", contentType: "text/html" }]);
    const r = await fetchImageBytes("https://x/a.jpg", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "unsupportedFormat");
  });

  it("rejects SVG as unsupportedFormat", async () => {
    const fetchImpl = buildFetch([{ bytes: new Uint8Array([1]), contentType: "image/svg+xml" }]);
    const r = await fetchImageBytes("https://x/a.svg", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "unsupportedFormat");
  });

  it("maps a download failure to network", async () => {
    const fetchImpl = buildFetch([{ throws: true }]);
    const r = await fetchImageBytes("https://x/a.jpg", "tok", fastDeps(fetchImpl));
    assert.equal("ok" in r ? "ok" : r.kind, "network");
  });
});
