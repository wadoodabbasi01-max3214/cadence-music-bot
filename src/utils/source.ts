export type Platform =
  | "youtube"
  | "spotify"
  | "apple"
  | "deezer"
  | "soundcloud"
  | "direct"
  | "other";

export type SearchSource =
  | "auto"
  | "youtube"
  | "youtube_music"
  | "soundcloud"
  | "spotify"
  | "apple_music"
  | "deezer";

export const SEARCH_SOURCE_CHOICES: { name: string; value: SearchSource }[] = [
  { name: "Auto (YouTube Music)", value: "auto" },
  { name: "YouTube", value: "youtube" },
  { name: "YouTube Music", value: "youtube_music" },
  { name: "SoundCloud", value: "soundcloud" },
  { name: "Spotify", value: "spotify" },
  { name: "Apple Music", value: "apple_music" },
  { name: "Deezer", value: "deezer" },
];

const SOURCE_PREFIXES: Record<Exclude<SearchSource, "auto">, string> = {
  youtube: "ytsearch",
  youtube_music: "ytsearch",
  soundcloud: "scsearch",
  spotify: "spsearch",
  apple_music: "amsearch",
  deezer: "dzsearch",
};

const KNOWN_QUERY_PREFIX =
  /^(?:ytsearch|ytmsearch|scsearch|spsearch|amsearch|dzsearch|ymsearch|vksearch|dzisrc|ftts):\/?\/?/i;

const DIRECT_EXTENSION =
  /\.(?:mp3|flac|wav|ogg|opus|m4a|aac|webm|m3u8?|mp4|mov|mkv)(?:[?#].*)?$/i;
const STREAM_HINT = /(?:stream|radio|icecast|shoutcast)/i;

export function isUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function isVoiceMessageUrl(value: string): boolean {
  return /^https?:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\//i.test(value.trim());
}

export function detectPlatform(url: string): Platform {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return "other";
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  if (host === "youtu.be" || host.endsWith("youtube.com") || host === "youtube-nocookie.com") {
    return "youtube";
  }
  if (host === "spotify.com" || host.endsWith(".spotify.com") || host === "spoti.fi") return "spotify";
  if (host === "music.apple.com" || host === "itunes.apple.com" || host.endsWith(".apple.com") && host.includes("music")) {
    return "apple";
  }
  if (host === "deezer.com" || host.endsWith(".deezer.com") || host === "deezer.page.link") return "deezer";
  if (host === "soundcloud.com" || host.endsWith(".soundcloud.com") || host === "on.soundcloud.com") {
    return "soundcloud";
  }
  if (DIRECT_EXTENSION.test(parsed.pathname) || STREAM_HINT.test(parsed.hostname + parsed.pathname)) {
    return "direct";
  }
  return "other";
}

export interface BuildQueryResult {
  query: string;
  isUrl: boolean;
  platform: Platform;
  source: Exclude<SearchSource, "auto">;
  explicitPrefix: boolean;
}

// YouTube share links carry tracking and playlist parameters (?si=...&list=...&t=...)
// that change nothing about which track plays. Keeping only the identifying
// parameter keeps resolution deterministic and avoids engines that mishandle
// URLs containing '&' (cmd.exe splits them into separate commands on Windows).
export function normalizeYoutubeUrl(raw: string): string {
  try {
    const url = new URL(raw.trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
    const keep = (key: string) => {
      const value = url.searchParams.get(key);
      url.search = "";
      if (value) url.searchParams.set(key, value);
    };
    if (host === "youtu.be") {
      url.search = "";
    } else if (host.endsWith("youtube.com") || host === "youtube-nocookie.com") {
      if (url.pathname === "/watch") keep("v");
      else if (url.pathname === "/playlist") keep("list");
      else url.search = "";
    }
    return url.toString();
  } catch {
    return raw.trim();
  }
}


export function buildSearchQuery(
  rawQuery: string,
  preferredSource: SearchSource = "auto",
  fallbackSource: Exclude<SearchSource, "auto"> = "youtube_music",
): BuildQueryResult {
  const query = rawQuery.trim();
  const fallbackPrefix = SOURCE_PREFIXES[fallbackSource];
  const preferredPrefix = preferredSource === "auto" ? fallbackPrefix : SOURCE_PREFIXES[preferredSource];

  if (/^ftts:\/\//i.test(query)) {
    return { query, isUrl: false, platform: "other", source: fallbackSource, explicitPrefix: true };
  }
  if (KNOWN_QUERY_PREFIX.test(query)) {
    // YouTube Music search was removed with the youtube-source plugin; yt-dlp serves ytsearch.
    const normalized = query.replace(/^ytmsearch:/i, "ytsearch:");
    return { query: normalized, isUrl: false, platform: "other", source: fallbackSource, explicitPrefix: true };
  }
  if (isUrl(query)) {
    const platform = detectPlatform(query);
    return {
      query: platform === "youtube" ? normalizeYoutubeUrl(query) : query,
      isUrl: true,
      platform,
      source: fallbackSource,
      explicitPrefix: false,
    };
  }
  return {
    query: `${preferredPrefix}:${query}`,
    isUrl: false,
    platform: "other",
    source: preferredSource === "auto" ? fallbackSource : preferredSource,
    explicitPrefix: false,
  };
}

export function buildSearchPrefix(source: SearchSource, query: string): string {
  const trimmed = query.trim();
  if (KNOWN_QUERY_PREFIX.test(trimmed) || isUrl(trimmed)) return trimmed;
  if (source === "auto") return trimmed;
  return `${SOURCE_PREFIXES[source]}:${trimmed}`;
}

export interface ParsedSpotifyUrl {
  type: "track" | "album" | "playlist" | "artist" | "episode" | "show";
  id: string;
}

export function parseSpotifyUrl(value: string): ParsedSpotifyUrl | null {
  const trimmed = value.trim();
  const uriMatch = /^spotify:(track|album|playlist|artist|episode|show):([A-Za-z0-9]+)$/i.exec(trimmed);
  if (uriMatch?.[1] && uriMatch[2]) {
    return { type: uriMatch[1].toLowerCase() as ParsedSpotifyUrl["type"], id: uriMatch[2] };
  }
  if (!isUrl(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!host.endsWith("spotify.com") && host !== "spoti.fi") return null;
  if (host === "spoti.fi") return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const typeIndex = parts.findIndex((part) =>
    ["track", "album", "playlist", "artist", "episode", "show"].includes(part.toLowerCase()),
  );
  if (typeIndex === -1) return null;
  const type = parts[typeIndex]?.toLowerCase() as ParsedSpotifyUrl["type"];
  let id = parts[typeIndex + 1];
  if (!id) return null;
  if (type === "playlist" && !id.startsWith("spotify:")) id = id;
  if (!/^[A-Za-z0-9]+$/.test(id) && !/^spotify:playlist:[A-Za-z0-9]+$/.test(id)) {
    // Handle locale-prefixed "playlist/37i9dQ..." and "embed/playlist/...".
    id = id.replace(/[^A-Za-z0-9]/g, "");
  }
  return id ? { type, id } : null;
}

export interface ParsedAppleMusicUrl {
  type: "track" | "album" | "playlist" | "artist" | "unknown";
  id?: string;
  trackId?: string;
  storefront: string;
}

export function parseAppleMusicUrl(value: string): ParsedAppleMusicUrl | null {
  if (!isUrl(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!host.endsWith("apple.com")) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const storefront = parts[0] && parts[0].length === 2 ? parts[0].toLowerCase() : "us";
  const offset = parts[0] && parts[0].length === 2 ? 1 : 0;
  const kind = (parts[offset] ?? "").toLowerCase();
  const slugOrId = parts[offset + 1] ?? "";
  const plainId = parts[offset + 2] ?? slugOrId;
  const trackId = url.searchParams.get("i") ?? undefined;

  if (kind === "album") {
    const id = /\d+/.exec(plainId)?.[0] ?? /\d+/.exec(slugOrId)?.[0];
    return { type: trackId ? "track" : "album", id, trackId, storefront };
  }
  if (kind === "song") {
    const id = /\d+/.exec(plainId)?.[0] ?? /\d+/.exec(slugOrId)?.[0];
    return { type: "track", id, trackId: id, storefront };
  }
  if (kind === "playlist") {
    const id = /pl\.[A-Za-z0-9_-]+/.exec(plainId)?.[0] ?? /pl\.[A-Za-z0-9_-]+/.exec(slugOrId)?.[0];
    return { type: "playlist", id, storefront };
  }
  if (kind === "artist") {
    const id = /\d+/.exec(plainId)?.[0] ?? /\d+/.exec(slugOrId)?.[0];
    return { type: "artist", id, storefront };
  }
  return { type: "unknown", storefront };
}

export interface ParsedDeezerUrl {
  type: "track" | "album" | "playlist" | "artist";
  id: string;
}

export function parseDeezerUrl(value: string): ParsedDeezerUrl | null {
  if (!isUrl(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!url.hostname.toLowerCase().endsWith("deezer.com")) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const index = parts.findIndex((part) => ["track", "album", "playlist", "artist"].includes(part.toLowerCase()));
  const id = index >= 0 ? /^\d+$/.exec(parts[index + 1] ?? "")?.[0] : undefined;
  if (index === -1 || !id) return null;
  return { type: parts[index]!.toLowerCase() as ParsedDeezerUrl["type"], id };
}

export function platformLabel(sourceName: string | undefined): string {
  switch ((sourceName ?? "").toLowerCase()) {
    case "youtube":
      return "YouTube";
    case "youtubemusic":
      return "YouTube Music";
    case "soundcloud":
      return "SoundCloud";
    case "spotify":
      return "Spotify";
    case "applemusic":
      return "Apple Music";
    case "deezer":
      return "Deezer";
    case "bandcamp":
      return "Bandcamp";
    case "twitch":
      return "Twitch";
    case "vimeo":
      return "Vimeo";
    case "http":
      return "Direct link";
    case "flowery-tts":
    case "flowerytts":
      return "Text to speech";
    case "yandexmusic":
      return "Yandex Music";
    case "vkmusic":
      return "VK Music";
    case "tidal":
      return "Tidal";
    case "qobuz":
      return "Qobuz";
    case "jiosaavn":
      return "JioSaavn";
    default:
      return sourceName ? sourceName.charAt(0).toUpperCase() + sourceName.slice(1) : "Unknown";
  }
}

export function isSearchablePlatform(sourceName: string | undefined): boolean {
  const source = (sourceName ?? "").toLowerCase();
  return ["youtube", "youtubemusic", "soundcloud"].includes(source);
}
