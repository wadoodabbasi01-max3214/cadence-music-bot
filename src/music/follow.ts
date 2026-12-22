import type { LavalinkManager, Player, Track } from "lavalink-client";
import type { BotClient } from "../bot/client.js";
import type { AppConfig } from "../config.js";
import { logger } from "../logger.js";
import { errorMessage } from "../utils/errors.js";
import { normalizeText } from "../utils/format.js";
import { resolveTracks, type PlaylistSummary } from "./resolver.js";

const log = logger.child("follow");

const FOLLOW_KEY = "followedPlaylist";
const SYNC_INTERVAL_MS = 90_000;
const MAX_TRACKED = 2000;
const MAX_ADDED_PER_SYNC = 50;

export type ResolveConfig = Pick<AppConfig, "defaultSearchPlatform" | "httpTimeoutMs">;

export interface FollowedPlaylist {
  url: string;
  name: string;
  author?: string;
  keys: string[];
  addedCount: number;
  lastSyncAt?: number;
  lastError?: string;
}

const syncing = new Set<string>();

export function trackKey(track: Pick<Track, "info">): string {
  return (
    track.info.identifier ||
    track.info.uri ||
    `${normalizeText(track.info.title)}|${normalizeText(track.info.author)}|${track.info.duration}`
  );
}

function softKey(track: Pick<Track, "info">): string {
  return `${normalizeText(track.info.title)}|${normalizeText(track.info.author)}|${Math.round(track.info.duration / 5000)}`;
}

export function getFollowedPlaylist(player: Player): FollowedPlaylist | undefined {
  const value = player.getData(FOLLOW_KEY) as FollowedPlaylist | undefined;
  if (!value || typeof value.url !== "string" || !Array.isArray(value.keys)) return undefined;
  return value;
}

export function setFollowedPlaylist(
  player: Player,
  summary: Pick<PlaylistSummary, "url" | "name" | "author">,
  tracks: readonly Track[],
): FollowedPlaylist {
  const keys = [...new Set(tracks.map((track) => trackKey(track)))];
  const followed: FollowedPlaylist = {
    url: summary.url ?? "",
    name: summary.name || "Playlist",
    author: summary.author,
    keys: keys.slice(-MAX_TRACKED),
    addedCount: 0,
  };
  player.setData(FOLLOW_KEY, followed);
  return followed;
}

export function clearFollowedPlaylist(player: Player): void {
  player.setData(FOLLOW_KEY, undefined);
}

function knownKeys(player: Player, followed: FollowedPlaylist): Set<string> {
  const keys = new Set<string>(followed.keys);
  const tracks: (Track | null | undefined)[] = [
    player.queue.current,
    ...(player.queue.tracks as Track[]),
    ...(player.queue.previous as Track[]),
  ];
  for (const track of tracks) {
    if (!track) continue;
    keys.add(trackKey(track));
    keys.add(softKey(track));
  }
  return keys;
}

export async function syncFollowedPlaylist(
  manager: LavalinkManager,
  config: ResolveConfig,
  player: Player,
  requester: unknown,
): Promise<number> {
  const followed = getFollowedPlaylist(player);
  if (!followed || !followed.url) return 0;
  if (!player.queue.current && !player.playing) return 0;
  if (syncing.has(player.guildId)) return 0;

  syncing.add(player.guildId);
  try {
    const result = await resolveTracks(manager, config, followed.url, requester);
    const known = knownKeys(player, followed);
    const fresh: Track[] = [];
    for (const track of result.tracks) {
      const key = trackKey(track);
      const soft = softKey(track);
      if (!key || known.has(key) || known.has(soft)) continue;
      known.add(key);
      known.add(soft);
      fresh.push(track);
      if (fresh.length >= MAX_ADDED_PER_SYNC) break;
    }
    const latest = getFollowedPlaylist(player);
    if (!latest || latest.url !== followed.url) return 0;
    latest.lastSyncAt = Date.now();
    if (fresh.length === 0) {
      latest.lastError = undefined;
      player.setData(FOLLOW_KEY, latest);
      return 0;
    }
    await player.queue.add(fresh);
    latest.keys = [...latest.keys, ...fresh.map((track) => trackKey(track))].slice(-MAX_TRACKED);
    latest.addedCount = (latest.addedCount ?? 0) + fresh.length;
    latest.lastError = undefined;
    player.setData(FOLLOW_KEY, latest);
    log.info(`Followed playlist "${latest.name}": queued ${fresh.length} new track(s) in guild ${player.guildId}`);
    return fresh.length;
  } catch (error) {
    const latest = getFollowedPlaylist(player);
    if (latest) {
      latest.lastError = errorMessage(error);
      player.setData(FOLLOW_KEY, latest);
    }
    log.warn(`Could not sync followed playlist in guild ${player.guildId}: ${errorMessage(error)}`);
    return 0;
  } finally {
    syncing.delete(player.guildId);
  }
}

export function startPlaylistFollower(client: BotClient): NodeJS.Timeout {
  const requester = { id: client.user?.id ?? "autoplay", username: "Autoplay" };
  const tick = (): void => {
    for (const player of client.lavalink.players.values()) {
      if (!getFollowedPlaylist(player)) continue;
      if (!player.queue.current && !player.playing) continue;
      void syncFollowedPlaylist(client.lavalink, client.config, player, requester)
        .then((added) => {
          if (added > 0) void refreshAfterSync(client, player);
        })
        .catch((error: unknown) => log.warn(`Playlist follower tick failed: ${errorMessage(error)}`));
    }
  };
  const timer = setInterval(tick, SYNC_INTERVAL_MS);
  timer.unref?.();
  return timer;
}

async function refreshAfterSync(client: BotClient, player: Player): Promise<void> {
  const { refreshPlayerPanel } = await import("../bot/ui/panel.js");
  await refreshPlayerPanel(client, player).catch(() => undefined);
}
