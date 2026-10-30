// HTTP adapter for MusicBrainz (release-group search) + the Cover Art Archive (front-cover
// fetch) + the cover-byte download used for data-mode image results.
// Stateless: every call is a fresh HTTPS round-trip. No cache, no API key.
// All failures are returned as structured `SourceError` values — this module never throws.

/** MusicBrainz etiquette: descriptive User-Agent on every outbound request. */
const USER_AGENT = "Clack-Trivia-Image-Search/1.0 (https://github.com/francoislg/clack)";

const MUSICBRAINZ_SEARCH_BASE = "https://musicbrainz.org/ws/2/release-group/";
const COVERART_BASE = "https://coverartarchive.org/release-group/";

const DEFAULT_TIMEOUT_MS = 5000;
const RATE_LIMIT_RETRIES = 2;
const BACKOFF_BASE_MS = 500;
const SEARCH_LIMIT = 25;
/** Cap on downloaded cover bytes — Claude's vision input has practical size limits. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Structured error shape matching the visual-questions external image-search contract. */
export interface SourceError {
  kind: "notFound" | "rateLimit" | "network" | "unknown" | "unsupportedFormat";
  message: string;
}

/** Subset of a MusicBrainz release-group search entry the plugin reads. */
export interface ReleaseGroup {
  id: string;
  title?: string;
  "artist-credit"?: Array<{ name?: string }>;
  "secondary-types"?: string[];
}

/** A fielded album lookup, or free text when only a loose description is known. */
export type AlbumSearch = { album: string; artist?: string } | { query: string };

/** Backslash-escape every Lucene query-syntax special character. */
export function escapeLucene(value: string): string {
  return value.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, "\\$&");
}

/** Build the MusicBrainz release-group Lucene query for a search. */
export function buildReleaseGroupQuery(search: AlbumSearch): string {
  if ("query" in search) return search.query;
  const base = `releasegroup:"${escapeLucene(search.album)}" AND primarytype:album`;
  return search.artist ? `${base} AND artist:"${escapeLucene(search.artist)}"` : base;
}

interface ReleaseGroupSearchResponse {
  "release-groups"?: ReleaseGroup[];
}

/** Injectable dependencies — defaults use the real `fetch`, `setTimeout`-backed sleep, and `Math.random`. */
export interface MusicBrainzDeps {
  fetchImpl?: typeof fetch;
  /** Backoff sleep. Injected in tests to avoid real timers. */
  sleep?: (ms: number) => Promise<void>;
  /** Jitter source. Injected in tests for determinism. */
  random?: () => number;
  timeoutMs?: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

/** The underlying cause of a failed fetch: its error code when present, else its message. */
function errorCause(err: unknown): string | undefined {
  if (!(err instanceof Error)) return undefined;
  const cause = err.cause;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string"
  ) {
    return cause.code;
  }
  if (cause instanceof Error) return cause.message;
  return undefined;
}

function isError(result: { ok: true } | SourceError): result is SourceError {
  return !("ok" in result);
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  extraHeaders: { [name: string]: string },
): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT, ...extraHeaders },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(id);
  }
}

/**
 * GET a URL with bounded retry-with-backoff, returning the raw `Response` on a 2xx.
 * Status handling:
 * - 429/503: up to 2 jittered exponential-backoff retries, then `rateLimit`.
 * - other 5xx: one retry, then `network`.
 * - 404: `notFound`.
 * - timeout/connection failure: one retry, then `network` (message carries the underlying cause code).
 * Body parsing (and the `unknown` malformed-body case) is the caller's responsibility.
 */
async function requestRaw(
  url: string,
  deps: MusicBrainzDeps = {},
  extraHeaders: { [name: string]: string } = {},
): Promise<{ ok: true; response: Response } | SourceError> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const random = deps.random ?? Math.random;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let rateLimitAttempts = 0;
  let serverErrorRetried = false;
  let networkErrorRetried = false;

  while (true) {
    let res: Response;
    try {
      res = await fetchWithTimeout(fetchImpl, url, timeoutMs, extraHeaders);
    } catch (err) {
      if (!networkErrorRetried) {
        networkErrorRetried = true;
        await sleep(BACKOFF_BASE_MS);
        continue;
      }
      const message = err instanceof Error ? err.message : String(err);
      const cause = errorCause(err);
      return {
        kind: "network",
        message: `request failed: ${message}${cause ? ` (${cause})` : ""}`,
      };
    }

    if (res.ok) return { ok: true, response: res };

    if (res.status === 404) {
      return { kind: "notFound", message: "upstream returned 404" };
    }

    if (res.status === 429 || res.status === 503) {
      if (rateLimitAttempts < RATE_LIMIT_RETRIES) {
        const backoff = BACKOFF_BASE_MS * 2 ** rateLimitAttempts;
        await sleep(backoff + Math.floor(backoff * random()));
        rateLimitAttempts++;
        continue;
      }
      return { kind: "rateLimit", message: `upstream rate-limited (HTTP ${res.status})` };
    }

    if (res.status >= 500) {
      if (!serverErrorRetried) {
        serverErrorRetried = true;
        await sleep(BACKOFF_BASE_MS);
        continue;
      }
      return { kind: "network", message: `upstream server error (HTTP ${res.status})` };
    }

    return { kind: "unknown", message: `unexpected upstream status ${res.status}` };
  }
}

/**
 * Search MusicBrainz release-groups (album-as-work granularity) for `search`.
 * Returns the candidate list in rank order — an empty list is `ok` (the
 * caller's selection loop turns it into `notFound`). Studio albums are moved
 * before compilations/live/soundtracks, without excluding them.
 */
export async function searchReleaseGroups(
  search: AlbumSearch,
  deps: MusicBrainzDeps = {},
): Promise<{ ok: true; releaseGroups: ReleaseGroup[] } | SourceError> {
  const url = `${MUSICBRAINZ_SEARCH_BASE}?query=${encodeURIComponent(buildReleaseGroupQuery(search))}&fmt=json&limit=${SEARCH_LIMIT}`;
  const raw = await requestRaw(url, deps, { Accept: "application/json" });
  if (isError(raw)) return raw;
  let json: unknown;
  try {
    json = await raw.response.json();
  } catch {
    return { kind: "unknown", message: "release-group search was HTTP 200 but not valid JSON" };
  }
  if (typeof json !== "object" || json === null) {
    return { kind: "unknown", message: "release-group search response was not an object" };
  }
  const releaseGroups = (json as ReleaseGroupSearchResponse)["release-groups"];
  if (!Array.isArray(releaseGroups)) {
    return { kind: "unknown", message: "release-group search response missing release-groups" };
  }
  const hasSecondary = (group: ReleaseGroup): boolean =>
    (group["secondary-types"]?.length ?? 0) > 0;
  return {
    ok: true,
    releaseGroups: [
      ...releaseGroups.filter((group) => !hasSecondary(group)),
      ...releaseGroups.filter(hasSecondary),
    ],
  };
}

/** The only thumbnail sizes the Cover Art Archive serves; any other suffix redirects to the full-size original. */
export const COVER_WIDTHS = [250, 500, 1200] as const;
export type CoverWidth = (typeof COVER_WIDTHS)[number];
export const DEFAULT_COVER_WIDTH: CoverWidth = 500;

/** The canonical CAA front-cover URL for a release-group MBID at the given thumbnail width. */
export function frontCoverUrl(mbid: string, width: CoverWidth = DEFAULT_COVER_WIDTH): string {
  return `${COVERART_BASE}${encodeURIComponent(mbid)}/front-${width}`;
}

/**
 * Probe the Cover Art Archive for a release-group's front cover. CAA 404 means the
 * release-group has no cover art — the caller advances to its next candidate. On
 * success returns the CANONICAL front-<width> URL (not the post-redirect target), so the
 * same album at the same width always yields the same `imageUrl`; `fetchImageBytes`
 * downloads it separately (fetch follows the 307 itself).
 */
export async function fetchFrontCover(
  mbid: string,
  width: CoverWidth = DEFAULT_COVER_WIDTH,
  deps: MusicBrainzDeps = {},
): Promise<{ ok: true; coverUrl: string } | SourceError> {
  const url = frontCoverUrl(mbid, width);
  const raw = await requestRaw(url, deps);
  if (isError(raw)) return raw;
  return { ok: true, coverUrl: url };
}

const EXTENSION_MIME: { [ext: string]: string } = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

function mimeFromUrl(url: string): string | undefined {
  const match = /\.([a-z0-9]+)(?:\?.*)?$/i.exec(url);
  const ext = match?.[1]?.toLowerCase();
  return ext ? EXTENSION_MIME[ext] : undefined;
}

/**
 * Download a cover image and return it base64-encoded for a data-mode image content block.
 * MIME is read from the `Content-Type` header, falling back to the URL extension.
 * SVG and oversized payloads return `unsupportedFormat`.
 */
export async function fetchImageBytes(
  url: string,
  deps: MusicBrainzDeps = {},
): Promise<{ ok: true; data: string; mimeType: string } | SourceError> {
  const raw = await requestRaw(url, deps);
  if (isError(raw)) return raw;
  const headerMime = raw.response.headers.get("content-type")?.split(";")[0]?.trim();
  const mimeType = headerMime || mimeFromUrl(url) || "";
  if (!mimeType.startsWith("image/")) {
    return { kind: "unknown", message: `unexpected content-type "${mimeType || "(none)"}"` };
  }
  if (mimeType === "image/svg+xml") {
    return { kind: "unsupportedFormat", message: "cover is SVG and won't render reliably" };
  }

  let buffer: ArrayBuffer;
  try {
    buffer = await raw.response.arrayBuffer();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { kind: "network", message: `failed reading image bytes: ${message}` };
  }
  if (buffer.byteLength > MAX_IMAGE_BYTES) {
    return {
      kind: "unsupportedFormat",
      message: `cover exceeds ${MAX_IMAGE_BYTES}-byte limit (${buffer.byteLength})`,
    };
  }
  return { ok: true, data: Buffer.from(buffer).toString("base64"), mimeType };
}
