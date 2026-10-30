import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import {
  imageAndTextResult,
  MAX_QUERY_LENGTH,
  sourceErrorResult,
  validateQuery,
  type ImageSourceError,
} from "../../plugins-sdk/sdk.js";
import {
  COVER_WIDTHS,
  searchReleaseGroups,
  fetchFrontCover,
  fetchImageBytes,
  type AlbumSearch,
  type ReleaseGroup,
  type MusicBrainzDeps,
} from "./musicbrainz.js";

/** Bounds the CAA round-trips per lookup — beyond the top 3 the query is too obscure. */
const CAA_FETCH_BUDGET = 3;

const DESCRIPTION =
  "Album cover art via MusicBrainz + Cover Art Archive (keyless). Best for 'what album is this " +
  "cover?'. Returns the canonical front cover inline plus artist/album metadata. Whenever you " +
  "know the album, pass `album` (and `artist`) — e.g. artist 'Nirvana', album 'Nevermind'. " +
  "That fielded search matches the original album; free text matches tribute and cover albums " +
  "first. `vague_query` is only for when you don't know the album title (e.g. 'dark side " +
  "moon'). Check the returned `title`. Note: some covers print the title — prefer iconic " +
  "textless covers for guessing.";

export interface FindAlbumDeps {
  searchReleaseGroups: typeof searchReleaseGroups;
  fetchFrontCover: typeof fetchFrontCover;
  fetchImageBytes: typeof fetchImageBytes;
  musicBrainzDeps?: MusicBrainzDeps;
}

export const defaultFindAlbumDeps: FindAlbumDeps = {
  searchReleaseGroups,
  fetchFrontCover,
  fetchImageBytes,
};

function albumTitle(releaseGroup: ReleaseGroup): string {
  const artist = releaseGroup["artist-credit"]?.[0]?.name;
  const title = releaseGroup.title ?? "";
  return artist ? `${artist} – ${title}` : title;
}

function isPresent(value: string | undefined): value is string {
  return value !== undefined && value.trim().length > 0;
}

/**
 * Turn the tool args into a search: fielded when `album` is set, free text from `vague_query`
 * otherwise. `subject` names the lookup in the not-found message.
 */
function resolveSearch(args: {
  artist?: string;
  album?: string;
  vague_query?: string;
}): { ok: true; search: AlbumSearch; subject: string } | { ok: false; error: ImageSourceError } {
  if (isPresent(args.album)) {
    const album = validateQuery(args.album, MAX_QUERY_LENGTH, "album");
    if (!album.ok) return album;
    if (!isPresent(args.artist)) {
      return { ok: true, search: { album: album.query }, subject: album.query };
    }
    const artist = validateQuery(args.artist, MAX_QUERY_LENGTH, "artist");
    if (!artist.ok) return artist;
    return {
      ok: true,
      search: { album: album.query, artist: artist.query },
      subject: `${artist.query} ${album.query}`,
    };
  }
  if (args.vague_query !== undefined) {
    const query = validateQuery(args.vague_query, MAX_QUERY_LENGTH, "vague_query");
    if (!query.ok) return query;
    return { ok: true, search: { query: query.query }, subject: query.query };
  }
  return {
    ok: false,
    error: {
      kind: "notFound",
      message: "pass album (with artist when known), or vague_query when the title is unknown",
    },
  };
}

export function createFindAlbumTool(deps: FindAlbumDeps = defaultFindAlbumDeps) {
  return tool(
    "find_album",
    DESCRIPTION,
    {
      artist: z
        .string()
        .optional()
        .describe("The album's artist, e.g. 'Nirvana'. Pass with `album`."),
      album: z.string().optional().describe("The album title alone, e.g. 'Nevermind'."),
      vague_query: z
        .string()
        .optional()
        .describe(
          "Only when you don't know the album title: a few words you do know, e.g. 'dark side " +
            "moon'. Never use it for a known artist and album. Ignored when `album` is set.",
        ),
      width: z
        .literal(COVER_WIDTHS)
        .optional()
        .describe(
          "Cover width in pixels: 250, 500 (default) or 1200 — the only sizes the Cover Art Archive serves.",
        ),
    },
    async (args) => {
      const resolved = resolveSearch(args);
      if (!resolved.ok) return sourceErrorResult(resolved.error);
      const { search, subject } = resolved;

      const searchResult = await deps.searchReleaseGroups(search, deps.musicBrainzDeps);
      if (!("ok" in searchResult)) return sourceErrorResult(searchResult);
      if (searchResult.releaseGroups.length === 0) {
        return sourceErrorResult({
          kind: "notFound",
          message: `no MusicBrainz release-group matches "${subject}"`,
        });
      }

      // Candidate fall-through: a release-group with no cover art (CAA 404) advances to the
      // next MusicBrainz result; any other CAA failure aborts the lookup.
      let selected: { releaseGroup: ReleaseGroup; coverUrl: string } | undefined;
      for (const releaseGroup of searchResult.releaseGroups.slice(0, CAA_FETCH_BUDGET)) {
        const coverResult = await deps.fetchFrontCover(
          releaseGroup.id,
          args.width,
          deps.musicBrainzDeps,
        );
        if ("ok" in coverResult) {
          selected = { releaseGroup, coverUrl: coverResult.coverUrl };
          break;
        }
        if (coverResult.kind !== "notFound") return sourceErrorResult(coverResult);
      }
      if (!selected) {
        return sourceErrorResult({
          kind: "notFound",
          message: "no cover art in top candidates",
        });
      }

      const bytesResult = await deps.fetchImageBytes(selected.coverUrl, deps.musicBrainzDeps);
      if (!("ok" in bytesResult)) return sourceErrorResult(bytesResult);

      return imageAndTextResult(bytesResult.data, bytesResult.mimeType, {
        source: "coverart",
        subjectId: `coverart:rg-${selected.releaseGroup.id}`,
        title: albumTitle(selected.releaseGroup),
        imageUrl: selected.coverUrl,
        license: "unknown",
        attribution: "via Cover Art Archive",
        format: "data",
      });
    },
  );
}
