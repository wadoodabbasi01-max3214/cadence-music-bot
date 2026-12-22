import type { LavalinkManager, Player, Track } from "lavalink-client";
import { findAutoplayTracks, getRecentTrackUris } from "./autoplay.js";

function playerTrackUris(player: Player): string[] {
  const tracks: (Track | null | undefined)[] = [
    player.queue.current,
    ...(player.queue.tracks as Track[]),
    ...(player.queue.previous as Track[]),
  ];
  return tracks.filter((track): track is Track => Boolean(track)).map((track) => track.info.uri);
}

export async function buildSuggestions(
  manager: LavalinkManager,
  player: Player,
  requester: unknown,
): Promise<Track[]> {
  const current = player.queue.current;
  if (!current) return [];
  const queued = new Set(playerTrackUris(player));
  const recent = getRecentTrackUris(player).filter((uri) => !queued.has(uri));
  const suggestions = await findAutoplayTracks(manager, current, [...queued, ...recent], requester);
  return suggestions.filter((track) => {
    const uri = track.info.uri;
    return Boolean(uri) && !queued.has(uri);
  });
}
