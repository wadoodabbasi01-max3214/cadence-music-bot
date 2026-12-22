import type { Player, Track } from "lavalink-client";
import type { AppConfig } from "../config.js";

export interface SyncedLine {
  timestamp: number;
  text: string;
}

export interface LyricsDocument {
  provider: string;
  title: string;
  artist: string;
  plain: string | null;
  synced: SyncedLine[];
  instrumental: boolean;
  sourceUrl?: string;
}

interface LrclibRecord {
  id?: number;
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

interface LyricsFetchOptions {
  baseUrl: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export function cleanLyricsQuery(title: string, author: string): { title: string; artist: string } {
  const cleanedTitle = title
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\b(official|video|audio|lyrics?|visualizer|music video|hd|hq|4k|remaster(?:ed)?)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleanedArtist = author
    .replace(/\s*-\s*topic\s*$/i, "")
    .replace(/\b(vevo|official)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return { title: cleanedTitle || title.trim(), artist: cleanedArtist || author.trim() };
}

const TIMESTAMP_TAG = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLrc(synced: string): SyncedLine[] {
  const lines: { timestamp: number; text: string }[] = [];
  for (const rawLine of synced.split(/\r?\n/)) {
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    TIMESTAMP_TAG.lastIndex = 0;
    while ((match = TIMESTAMP_TAG.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fractionRaw = match[3] ?? "0";
      const fraction = Number(fractionRaw.padEnd(3, "0").slice(0, 3));
      timestamps.push(minutes * 60_000 + seconds * 1000 + fraction);
    }
    if (timestamps.length === 0) continue;
    const text = rawLine.replace(TIMESTAMP_TAG, "").trim();
    if (!text) continue;
    for (const timestamp of timestamps) lines.push({ timestamp, text });
  }
  lines.sort((a, b) => a.timestamp - b.timestamp);
  return lines;
}

export function findActiveLineIndex(lines: SyncedLine[], positionMs: number): number {
  if (lines.length === 0) return -1;
  let low = 0;
  let high = lines.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((lines[mid]?.timestamp ?? 0) <= positionMs) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer;
}

function pickBestRecord(records: LrclibRecord[], durationMs: number): LrclibRecord | undefined {
  const targetSeconds = durationMs / 1000;
  const withLyrics = records.filter((record) => record.syncedLyrics || record.plainLyrics || record.instrumental);
  const pool = withLyrics.length > 0 ? withLyrics : records;
  return [...pool].sort((a, b) => {
    const aHasSynced = a.syncedLyrics ? 0 : 1;
    const bHasSynced = b.syncedLyrics ? 0 : 1;
    if (aHasSynced !== bHasSynced) return aHasSynced - bHasSynced;
    const aDelta = Math.abs((a.duration ?? Number.MAX_SAFE_INTEGER) - targetSeconds);
    const bDelta = Math.abs((b.duration ?? Number.MAX_SAFE_INTEGER) - targetSeconds);
    return aDelta - bDelta;
  })[0];
}

async function fetchLrclibRecord(
  title: string,
  artist: string,
  durationMs: number,
  options: LyricsFetchOptions,
): Promise<LrclibRecord | undefined> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = { "user-agent": "SadaEDilDiscordBot/1.0 (https://github.com)" };
  const signal = AbortSignal.timeout(options.timeoutMs);
  const params = new URLSearchParams({ track_name: title, artist_name: artist });
  if (Number.isFinite(durationMs) && durationMs > 0) {
    params.set("duration", String(Math.round(durationMs / 1000)));
  }
  const attempts = [
    `${options.baseUrl}/search?${params.toString()}`,
    `${options.baseUrl}/search?${new URLSearchParams({ q: `${title} ${artist}`.trim() }).toString()}`,
  ];
  for (const url of attempts) {
    try {
      const response = await fetchImpl(url, { headers, signal });
      if (!response.ok) continue;
      const payload = (await response.json()) as unknown;
      const records = Array.isArray(payload) ? (payload as LrclibRecord[]) : [payload as LrclibRecord];
      const valid = records.filter((record) => record && typeof record === "object");
      const best = pickBestRecord(valid, durationMs);
      if (best) return best;
    } catch {
      // Try the next query shape.
    }
  }
  return undefined;
}

export async function fetchLyricsFromLrclib(
  track: { title: string; author: string; duration: number },
  options: LyricsFetchOptions,
): Promise<LyricsDocument | null> {
  const query = cleanLyricsQuery(track.title, track.author);
  const record = await fetchLrclibRecord(query.title, query.artist, track.duration, options);
  if (!record) return null;
  return lrclibToDocument(record, track.title, track.author);
}

export function lrclibToDocument(record: LrclibRecord, fallbackTitle = "", fallbackArtist = ""): LyricsDocument {
  const synced = record.syncedLyrics ? parseLrc(record.syncedLyrics) : [];
  return {
    provider: "LRCLIB",
    title: record.trackName || fallbackTitle,
    artist: record.artistName || fallbackArtist,
    plain: record.plainLyrics ?? null,
    synced,
    instrumental: record.instrumental === true,
    sourceUrl: record.id ? `https://lrclib.net/lyrics/${record.id}` : undefined,
  };
}

export async function getLyricsForTrack(
  player: Player,
  track: Track,
  config: Pick<AppConfig, "lrclibBaseUrl" | "httpTimeoutMs">,
): Promise<LyricsDocument | null> {
  // 1. Ask Lavalink first (LavaSrc lyrics sources: Spotify, YouTube, LRCLIB).
  try {
    const result = await player.getLyrics(track, false);
    if (result && (result.text || result.lines?.length)) {
      const lines = (result.lines ?? [])
        .filter((line) => typeof line.line === "string" && line.line.trim().length > 0)
        .map((line) => ({ timestamp: line.timestamp, text: line.line.trim() }));
      return {
        provider: result.provider || result.sourceName || "Lavalink",
        title: track.info.title,
        artist: track.info.author,
        plain: result.text ?? null,
        synced: lines,
        instrumental: false,
      };
    }
  } catch {
    // LavaLyrics endpoint can be unavailable without the plugin; fall through to LRCLIB.
  }

  // 2. Fall back to the free LRCLIB API.
  try {
    return await fetchLyricsFromLrclib(
      { title: track.info.title, author: track.info.author, duration: track.info.duration },
      { baseUrl: config.lrclibBaseUrl, timeoutMs: config.httpTimeoutMs },
    );
  } catch {
    return null;
  }
}

export function lyricsAsText(doc: LyricsDocument): string {
  if (doc.instrumental) return "This track is instrumental.";
  if (doc.synced.length > 0) return doc.synced.map((line) => line.text).join("\n");
  return doc.plain?.trim() || "No lyrics found.";
}

export function paginateLyrics(lines: readonly string[], maxChars = 3500): string[] {
  const pages: string[] = [];
  let current = "";
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (line.length > maxChars) {
      if (current) {
        pages.push(current);
        current = "";
      }
      for (let offset = 0; offset < line.length; offset += maxChars) {
        pages.push(line.slice(offset, offset + maxChars));
      }
      continue;
    }
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > maxChars) {
      if (current) pages.push(current);
      current = line;
    } else {
      current = candidate;
    }
  }
  if (current) pages.push(current);
  return pages.length > 0 ? pages : ["No lyrics found."];
}

export function lyricsLinesAsText(doc: LyricsDocument): string[] {
  if (doc.instrumental) return ["This track is instrumental."];
  if (doc.synced.length > 0) return doc.synced.map((line) => line.text);
  return (doc.plain?.trim() || "No lyrics found.").split(/\r?\n/);
}
