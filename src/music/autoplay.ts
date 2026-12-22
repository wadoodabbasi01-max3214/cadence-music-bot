import type { LavalinkManager, Player, SearchResult, Track } from "lavalink-client";
import { normalizeText } from "../utils/format.js";
import { searchTracks } from "./search.js";
import { warmPlayback } from "./prefetch.js";
import { syncFollowedPlaylist, type ResolveConfig } from "./follow.js";

const RECENT_KEY = "recentTrackUris";
const MAX_RECENT = 60;
const AUTOPLAY_BATCH = 5;

export function rememberTrack(player: { getData(key: string): unknown; setData(key: string, value: unknown): unknown }, track: Track): void {
  const uri = track.info.uri;
  const existing = Array.isArray(player.getData(RECENT_KEY)) ? (player.getData(RECENT_KEY) as string[]) : [];
  const next = [uri, ...existing.filter((item) => item !== uri)].slice(0, MAX_RECENT);
  player.setData(RECENT_KEY, next);
}

export function getRecentTrackUris(player: { getData(key: string): unknown }): string[] {
  const value = player.getData(RECENT_KEY);
  return Array.isArray(value) ? (value as string[]) : [];
}

export function buildAutoplayQueries(track: Track): string[] {
  const title = normalizeText(track.info.title) || track.info.title;
  const author = normalizeText(track.info.author) || track.info.author;
  const queries: string[] = [];
  if ((track.info.sourceName ?? "").toLowerCase() === "youtube" && track.info.identifier) {
    queries.push(`https://www.youtube.com/watch?v=${track.info.identifier}&list=RD${track.info.identifier}`);
  }
  queries.push(`ytsearch:${title} ${author}`.trim());
  if (author) queries.push(`ytsearch:${author} radio`.trim());
  queries.push(`ytsearch:${title} similar songs`.trim());
  return [...new Set(queries)];
}

function tracksFromResult(result: SearchResult | undefined, limit: number): Track[] {
  if (!result || !Array.isArray(result.tracks)) return [];
  return result.tracks.slice(0, limit);
}

export async function findAutoplayTracks(
  manager: LavalinkManager,
  lastTrack: Track,
  recentUris: readonly string[],
  requester: unknown,
): Promise<Track[]> {
  const excluded = new Set<string>([lastTrack.info.uri, ...recentUris]);
  const picked: Track[] = [];
  const pickedUris = new Set<string>();

  for (const query of buildAutoplayQueries(lastTrack)) {
    let result: SearchResult;
    try {
      result = await searchTracks(manager, { query }, requester);
    } catch {
      continue;
    }
    for (const candidate of tracksFromResult(result, 20)) {
      const uri = candidate.info.uri;
      if (!uri || excluded.has(uri) || pickedUris.has(uri)) continue;
      pickedUris.add(uri);
      picked.push(candidate);
      if (picked.length >= AUTOPLAY_BATCH) return picked;
    }
  }
  return picked;
}

export function createAutoPlayFunction(manager: LavalinkManager, requester: unknown, config: ResolveConfig) {
  return async (player: Player, lastTrack: Track): Promise<void> => {
    try {
      const added = await syncFollowedPlaylist(manager, config, player, requester);
      if (added > 0) {
        warmPlayback(player.queue.tracks[0]?.info?.uri);
        return;
      }
    } catch {
      // Fall through to autoplay suggestions if the followed playlist can't be refreshed.
    }
    if (!player.getData("autoplay") || !lastTrack) return;
    const recent = getRecentTrackUris(player);
    const tracks = await findAutoplayTracks(manager, lastTrack, recent, requester);
    if (tracks.length === 0) return;
    player.queue.add(tracks);
    warmPlayback(tracks[0]?.info.uri);
  };
}
