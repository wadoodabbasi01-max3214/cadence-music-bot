import type { LavalinkManager, SearchResult, Track } from "lavalink-client";
import type { AppConfig } from "../config.js";
import { mapWithConcurrency } from "../utils/async.js";
import { UserError, errorMessage } from "../utils/errors.js";
import {
  buildSearchQuery,
  detectPlatform,
  isUrl,
  type Platform,
  type SearchSource,
} from "../utils/source.js";
import {
  fetchAppleMusicFallback,
  fetchDeezerFallback,
  fetchSoundCloudFallback,
  fetchSpotifyFallback,
  type FallbackListing,
} from "./fallbacks.js";
import { searchTracks } from "./search.js";

export interface PlaylistSummary {
  name: string;
  author?: string;
  artworkUrl?: string;
  url?: string;
  type: string;
}

export interface ResolvedResult {
  tracks: Track[];
  playlist?: PlaylistSummary;
  loadType: SearchResult["loadType"] | "fallback";
  note?: string;
  queryUsed: string;
  isSearch: boolean;
}

export interface ResolveOptions {
  source?: SearchSource;
  searchLimit?: number;
}

const PLATFORM_FALLBACKS: Partial<
  Record<Platform, (url: string, timeoutMs: number) => Promise<FallbackListing | null>>
> = {
  spotify: fetchSpotifyFallback,
  apple: fetchAppleMusicFallback,
  deezer: fetchDeezerFallback,
  soundcloud: fetchSoundCloudFallback,
};

const PREFIX_PATTERN =
  /^(?:ytsearch|ytmsearch|scsearch|spsearch|amsearch|dzsearch|ymsearch|vksearch|dzisrc|ftts):\/?\/?/i;

function defaultSourceForPlatform(platform: AppConfig["defaultSearchPlatform"]): Exclude<SearchSource, "auto"> {
  switch (platform) {
    case "ytsearch":
      return "youtube";
    case "scsearch":
      return "soundcloud";
    case "spsearch":
      return "spotify";
    case "amsearch":
      return "apple_music";
    case "dzsearch":
      return "deezer";
    default:
      return "youtube_music";
  }
}

export function stripQueryPrefix(query: string): string {
  return query.replace(PREFIX_PATTERN, "").trim();
}

function normalizeSearchResult(result: SearchResult): {
  tracks: Track[];
  playlist?: PlaylistSummary;
  loadType: SearchResult["loadType"];
} {
  const tracks = Array.isArray(result.tracks) ? result.tracks : [];
  if (result.loadType === "playlist" && result.playlist) {
    return {
      tracks,
      loadType: result.loadType,
      playlist: {
        name: result.playlist.name || result.playlist.title || "Playlist",
        author: result.playlist.author,
        artworkUrl: result.playlist.thumbnail,
        url: result.playlist.uri,
        type: "playlist",
      },
    };
  }
  return { tracks, loadType: result.loadType };
}

async function firstSearchHit(
  manager: LavalinkManager,
  query: string,
  requester: unknown,
): Promise<Track | null> {
  try {
    const result = await searchTracks(manager, { query }, requester);
    return normalizeSearchResult(result).tracks[0] ?? null;
  } catch {
    return null;
  }
}

async function resolveViaFallback(
  manager: LavalinkManager,
  platform: Platform,
  url: string,
  requester: unknown,
  config: Pick<AppConfig, "httpTimeoutMs">,
): Promise<ResolvedResult | null> {
  const fetcher = PLATFORM_FALLBACKS[platform];
  if (!fetcher) return null;
  let listing: FallbackListing | null = null;
  try {
    listing = await fetcher(url, config.httpTimeoutMs);
  } catch {
    listing = null;
  }
  if (!listing || listing.tracks.length === 0) return null;

  const found = await mapWithConcurrency(listing.tracks, 4, async (item) =>
    firstSearchHit(manager, `ytsearch:${item.title} ${item.artist}`, requester),
  );
  const tracks = found.filter((track): track is Track => Boolean(track));
  if (tracks.length === 0) return null;

  const platformName = platform === "apple" ? "Apple Music" : platform.charAt(0).toUpperCase() + platform.slice(1);
  return {
    tracks,
    playlist:
      tracks.length > 1
        ? {
            name: listing.name,
            author: listing.author,
            artworkUrl: listing.artworkUrl,
            url: listing.url,
            type: platform,
          }
        : undefined,
    loadType: "fallback",
    note: `Resolved ${platformName} metadata and matched ${tracks.length} track${tracks.length === 1 ? "" : "s"} on YouTube.`,
    queryUsed: `fallback:${platform}`,
    isSearch: false,
  };
}

export async function resolveTracks(
  manager: LavalinkManager,
  config: Pick<AppConfig, "defaultSearchPlatform" | "httpTimeoutMs">,
  rawQuery: string,
  requester: unknown,
  options: ResolveOptions = {},
): Promise<ResolvedResult> {
  const input = rawQuery.trim();
  if (!input) throw new UserError("Give me a song name, link, or search query.");

  const fallbackSource = defaultSourceForPlatform(config.defaultSearchPlatform);
  const built = buildSearchQuery(input, options.source ?? "auto", fallbackSource);
  const attempts: string[] = [built.query];

  if (!built.isUrl && !built.explicitPrefix) {
    // yt-dlp's ytsearch is the most reliable fallback when a preferred source is
    // unavailable (for example Spotify without API credentials).
    if (built.source !== "youtube" && built.source !== "youtube_music") attempts.push(`ytsearch:${input}`);
  } else if (built.explicitPrefix && !/^ftts:\/\//i.test(input)) {
    const fallbackAttempt = `ytsearch:${stripQueryPrefix(input) || input}`;
    if (!built.query.toLowerCase().startsWith("ytsearch:") && !attempts.includes(fallbackAttempt)) {
      attempts.push(fallbackAttempt);
    }
  }

  let lastLoadType: SearchResult["loadType"] = "empty";
  let lastErrorText = "";

  for (const attempt of attempts) {
    let result: SearchResult;
    try {
      result = await searchTracks(manager, { query: attempt }, requester);
    } catch (error) {
      lastErrorText = errorMessage(error);
      lastLoadType = "error";
      continue;
    }
    const normalized = normalizeSearchResult(result);
    lastLoadType = normalized.loadType;
    if (normalized.loadType === "error" && result.exception?.message) {
      lastErrorText = result.exception.message;
    }
    if (normalized.tracks.length > 0) {
      const isSearch = normalized.loadType === "search";
      return {
        ...normalized,
        tracks: isSearch && options.searchLimit ? normalized.tracks.slice(0, options.searchLimit) : normalized.tracks,
        queryUsed: attempt,
        isSearch,
      };
    }
  }

  if (built.isUrl) {
    const platform = built.platform === "other" ? detectPlatform(input) : built.platform;
    const fallback = await resolveViaFallback(manager, platform, input, requester, config);
    if (fallback) return fallback;
  }

  if (built.explicitPrefix && lastErrorText) {
    throw new UserError(`Could not load that track. The music source returned an error: ${lastErrorText.slice(0, 180)}`);
  }
  if (built.isUrl && lastLoadType === "error") {
    const detail = lastErrorText ? ` (source said: ${lastErrorText.slice(0, 180)})` : "";
    throw new UserError(
      `I couldn't load that link. It may be private, region-locked, unsupported, or the source is temporarily unavailable.${detail}`,
    );
  }
  const hint =
    built.isUrl && built.platform !== "youtube" && built.platform !== "direct"
      ? " If this is a Spotify link, add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET for full playlist support."
      : "";
  throw new UserError(`No results found for **${input.slice(0, 100)}**.${hint}`);
}
