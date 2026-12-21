import {
  isUrl,
  parseAppleMusicUrl,
  parseDeezerUrl,
  parseSpotifyUrl,
} from "../utils/source.js";

export interface FallbackTrack {
  title: string;
  artist: string;
}

export interface FallbackListing {
  source: "spotify" | "apple" | "deezer" | "soundcloud";
  name: string;
  author?: string;
  artworkUrl?: string;
  url: string;
  tracks: FallbackTrack[];
}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

async function fetchText(url: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(url, {
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const text = await fetchText(url, timeoutMs, fetchImpl);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function extractScriptJson(html: string, id: string): unknown {
  const pattern = new RegExp(
    `<script[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)<\\/script>`,
    "i",
  );
  const match = pattern.exec(html);
  if (!match?.[1]) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

// ---------------------------------------------------------------------------
// Spotify (public embed JSON — no credentials required)
// ---------------------------------------------------------------------------

interface SpotifyEmbedTrack {
  title?: string;
  subtitle?: string;
  uri?: string;
}

interface SpotifyEmbedEntity {
  type?: string;
  name?: string;
  subtitle?: string;
  title?: string;
  artists?: { name?: string }[];
  trackList?: SpotifyEmbedTrack[];
  coverArt?: { sources?: { url?: string; width?: number; height?: number }[] };
  visualIdentity?: { image?: { url?: string }[] };
}

export function parseSpotifyEmbedHtml(html: string, fallbackUrl = ""): FallbackListing | null {
  const nextData = asRecord(extractScriptJson(html, "__NEXT_DATA__"));
  const pageProps = asRecord(nextData?.props)?.pageProps as Record<string, unknown> | undefined;
  const state = asRecord(pageProps?.state);
  const data = asRecord(state?.data);
  const entity = asRecord(data?.entity) as SpotifyEmbedEntity | null;
  if (!entity) return null;

  const trackList = Array.isArray(entity.trackList) ? entity.trackList : [];
  const tracks: FallbackTrack[] = [];
  for (const item of trackList) {
    const title = asString(item.title);
    const artist = asString(item.subtitle)?.replace(/\s*,\s*/g, ", ");
    if (title) tracks.push({ title, artist: artist ?? "Unknown artist" });
  }
  const entityTitle = asString(entity.name) ?? asString(entity.title);
  const entityArtist =
    asString(entity.subtitle) ??
    (Array.isArray(entity.artists)
      ? entity.artists
          .map((artist) => asString(artist?.name))
          .filter((name): name is string => Boolean(name))
          .join(", ")
      : undefined);
  if (tracks.length === 0 && entityTitle) {
    tracks.push({ title: entityTitle, artist: entityArtist || "Unknown artist" });
  }
  if (tracks.length === 0) return null;

  const artwork =
    entity.coverArt?.sources?.map((source) => source.url).find((url) => typeof url === "string") ??
    entity.visualIdentity?.image?.map((image) => image.url).find((url) => typeof url === "string");

  return {
    source: "spotify",
    name: entityTitle ?? "Spotify playlist",
    artworkUrl: artwork,
    url: fallbackUrl,
    tracks,
  };
}

export async function fetchSpotifyFallback(url: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<FallbackListing | null> {
  const parsed = parseSpotifyUrl(url);
  if (!parsed) return null;
  const embedType = parsed.type === "episode" || parsed.type === "show" ? parsed.type : parsed.type;
  const html = await fetchText(`https://open.spotify.com/embed/${embedType}/${parsed.id}`, timeoutMs, fetchImpl);
  if (!html) return null;
  return parseSpotifyEmbedHtml(html, url);
}

// ---------------------------------------------------------------------------
// Apple Music (iTunes lookup API + public page JSON)
// ---------------------------------------------------------------------------

interface ItunesItem {
  wrapperType?: string;
  kind?: string;
  trackName?: string;
  trackId?: number;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
  trackTimeMillis?: number;
}

export function mapItunesLookup(payload: unknown, url = "", fallbackName = "Apple Music"): FallbackListing | null {
  const record = asRecord(payload);
  const results = Array.isArray(record?.results) ? (record.results as ItunesItem[]) : [];
  if (results.length === 0) return null;
  const wrapper = results.find((item) => item.wrapperType === "collection" || item.wrapperType === "track");
  const songs = results.filter(
    (item) => (item.kind === "song" || item.wrapperType === "track") && typeof item.trackName === "string",
  );
  const list = songs.length > 0 ? songs : results.filter((item) => typeof item.trackName === "string");
  const tracks = list
    .map((item) => ({ title: item.trackName ?? "", artist: item.artistName ?? "Unknown artist" }))
    .filter((item) => item.title.length > 0);
  if (tracks.length === 0) return null;
  const artwork = (wrapper?.artworkUrl100 ?? list[0]?.artworkUrl100)?.replace("100x100bb", "600x600bb");
  return {
    source: "apple",
    name: wrapper?.collectionName ?? tracks[0]?.title ?? fallbackName,
    author: wrapper?.artistName,
    artworkUrl: artwork,
    url,
    tracks,
  };
}

function collectAppleSongs(value: unknown, out: FallbackTrack[], seen: Set<string>, depth = 0): void {
  if (depth > 12 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) collectAppleSongs(item, out, seen, depth + 1);
    return;
  }
  const node = asRecord(value);
  if (!node) return;

  const title =
    asString(node.songName) ??
    (node.artistName !== undefined || node.subtitle !== undefined ? asString(node.title) ?? asString(node.name) : undefined);
  const artist = asString(node.artistName) ?? asString(node.subtitle) ?? asString(node.artist);
  if (title && artist && title.length <= 200 && artist.length <= 200 && !title.includes("\n")) {
    const key = `${title.toLowerCase()}::${artist.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ title, artist });
    }
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === "description" || key === "text" || key === "lyrics") continue;
    if (typeof child === "object" && child !== null) collectAppleSongs(child, out, seen, depth + 1);
  }
}

export function parseAppleMusicPageHtml(html: string, url = "", fallbackName = "Apple Music"): FallbackListing | null {
  const serialized = extractScriptJson(html, "serialized-server-data");
  const tracks: FallbackTrack[] = [];
  if (serialized) collectAppleSongs(serialized, tracks, new Set());
  if (tracks.length === 0) {
    // Try schema.org MusicRecording JSON-LD objects if the serialized payload changed.
    const ldMatches = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const match of ldMatches) {
      try {
        const parsed = JSON.parse(match[1] ?? "");
        collectAppleSongs(parsed, tracks, new Set());
      } catch {
        // ignore malformed JSON-LD
      }
    }
  }
  if (tracks.length === 0) return null;
  const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(html);
  const ogImage = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html)?.[1];
  return {
    source: "apple",
    name: titleMatch?.[1]?.replace(/\s*[-–|]\s*Apple Music.*$/i, "").trim() || fallbackName,
    artworkUrl: ogImage,
    url,
    tracks,
  };
}

export async function fetchAppleMusicFallback(url: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<FallbackListing | null> {
  const parsed = parseAppleMusicUrl(url);
  if (!parsed) return null;
  const storefront = parsed.storefront || "us";

  if (parsed.type === "album" || parsed.type === "track" || parsed.type === "artist") {
    const lookupId = parsed.type === "track" ? parsed.trackId ?? parsed.id : parsed.id;
    if (lookupId) {
      const entity = parsed.type === "artist" ? "song" : "song";
      const lookupUrl = `https://itunes.apple.com/lookup?id=${encodeURIComponent(lookupId)}&entity=${entity}&limit=200&country=${encodeURIComponent(storefront)}`;
      const payload = await fetchJson<unknown>(lookupUrl, timeoutMs, fetchImpl);
      const mapped = mapItunesLookup(payload, url);
      if (mapped) return mapped;
    }
  }

  // Playlists (and anything lookup could not resolve): scrape the public Apple Music page.
  const page = await fetchText(url, timeoutMs, fetchImpl);
  if (!page) return null;
  return parseAppleMusicPageHtml(page, url);
}

// ---------------------------------------------------------------------------
// Deezer (public API — no ARL required)
// ---------------------------------------------------------------------------

interface DeezerTrack {
  title?: string;
  artist?: { name?: string };
  album?: { title?: string; cover_medium?: string; cover_big?: string };
}

interface DeezerCollection {
  title?: string;
  name?: string;
  artist?: { name?: string };
  album?: { cover_big?: string; cover_medium?: string };
  cover_medium?: string;
  cover_big?: string;
  picture_medium?: string;
  picture_big?: string;
  tracks?: { data?: DeezerTrack[] };
  data?: DeezerTrack[];
  error?: unknown;
}

function mapDeezerTracks(list: DeezerTrack[] | undefined): FallbackTrack[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => ({ title: asString(item.title) ?? "", artist: asString(item.artist?.name) ?? "Unknown artist" }))
    .filter((item) => item.title.length > 0);
}

export function mapDeezerEntity(
  payload: unknown,
  kind: "track" | "album" | "playlist" | "artist",
  url = "",
): FallbackListing | null {
  const entity = asRecord(payload) as DeezerCollection | null;
  if (!entity || entity.error) return null;

  if (kind === "track") {
    const title = asString(entity.title);
    const artist = asString(entity.artist?.name);
    if (!title) return null;
    return {
      source: "deezer",
      name: title,
      author: artist,
      artworkUrl: entity.album?.cover_big ?? entity.album?.cover_medium,
      url,
      tracks: [{ title, artist: artist ?? "Unknown artist" }],
    };
  }

  const tracks = mapDeezerTracks(kind === "artist" ? entity.data : entity.tracks?.data ?? entity.data);
  if (tracks.length === 0) return null;
  return {
    source: "deezer",
    name: asString(entity.title) ?? asString(entity.name) ?? (kind === "artist" ? `${asString(entity.name)} top tracks` : "Deezer playlist"),
    author: asString(entity.artist?.name) ?? asString(entity.name),
    artworkUrl: entity.cover_big ?? entity.cover_medium ?? entity.picture_big ?? entity.picture_medium,
    url,
    tracks,
  };
}

export async function fetchDeezerFallback(url: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): Promise<FallbackListing | null> {
  let target = url;
  if (isUrl(target) && new URL(target).hostname.toLowerCase().endsWith("deezer.page.link")) {
    try {
      const response = await fetchImpl(target, {
        redirect: "manual",
        headers: { "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const location = response.headers.get("location");
      if (location) target = location;
    } catch {
      // Use the original URL if resolving the short link fails.
    }
  }
  const parsed = parseDeezerUrl(target);
  if (!parsed) return null;
  const endpoint =
    parsed.type === "artist"
      ? `https://api.deezer.com/artist/${parsed.id}/top?limit=100`
      : `https://api.deezer.com/${parsed.type}/${parsed.id}`;
  const payload = await fetchJson<unknown>(endpoint, timeoutMs, fetchImpl);
  return mapDeezerEntity(payload, parsed.type, target);
}

// ---------------------------------------------------------------------------
// SoundCloud (public oEmbed metadata, used when direct resolving is unavailable)
// ---------------------------------------------------------------------------

export function parseSoundCloudOEmbed(payload: unknown, fallbackUrl = ""): FallbackListing | null {
  const record = asRecord(payload);
  if (!record) return null;
  const title = asString(record.title);
  if (!title) return null;
  const author = asString(record.author_name);
  return {
    source: "soundcloud",
    name: title,
    author,
    artworkUrl: asString(record.thumbnail_url),
    url: fallbackUrl || asString(record.url) || "",
    tracks: [{ title, artist: author ?? "Unknown artist" }],
  };
}

export async function fetchSoundCloudFallback(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<FallbackListing | null> {
  const endpoint = `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`;
  const payload = await fetchJson<unknown>(endpoint, timeoutMs, fetchImpl);
  return parseSoundCloudOEmbed(payload, url);
}
