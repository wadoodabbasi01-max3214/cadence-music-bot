import { ActivityType, Events, type Client, type Guild, type NonThreadGuildBasedChannel } from "discord.js";
import type { Player, Track } from "lavalink-client";
import type { BotClient } from "./client.js";
import { syncApplicationCommands } from "./deploy.js";
import { prefillAutoplay, rememberTrack } from "../music/autoplay.js";
import { warmPlayback } from "../music/prefetch.js";
import { resolveSendableChannel } from "../music/controller.js";
import { errorEmbed } from "./ui/embeds.js";
import { clearEmptyLeave, clearPlayerPanel, refreshPlayerPanel, scheduleEmptyLeave } from "./ui/panel.js";
import { trackToSaved } from "../services/database.js";
import { cleanLabel } from "../utils/format.js";
import { errorMessage } from "../utils/errors.js";
import { logger } from "../logger.js";

const log = logger.child("events");

const AUTOPLAY_REQUESTER = { id: "autoplay", username: "Autoplay" };
const TRACK_ERROR_NOTICE_MS = 10_000;
const REFRESH_NEXT_BEFORE_END_MS = 45_000;
const REFRESH_NEXT_MARKER = "refreshedNext";
const ERROR_SKIP_DELAY_MS = 2000;
const lastTrackErrorNotice = new Map<string, number>();
const errorSkipTimers = new Map<string, NodeJS.Timeout>();

function clearErrorSkip(guildId: string): void {
  const timer = errorSkipTimers.get(guildId);
  if (timer) {
    clearTimeout(timer);
    errorSkipTimers.delete(guildId);
  }
}

function scheduleErrorSkip(
  client: BotClient,
  player: Player,
  track: { info?: { identifier?: string | null } } | null | undefined,
): void {
  const guildId = player.guildId;
  if (errorSkipTimers.has(guildId)) return;
  const failedIdentifier = track?.info?.identifier ?? null;
  const timer = setTimeout(() => {
    errorSkipTimers.delete(guildId);
    const live = client.lavalink.getPlayer(guildId);
    if (!live || live !== player) return;
    const current = live.queue.current;
    if (!current) return;
    if ((current.info.identifier ?? null) !== failedIdentifier) return;
    log.info(`Track failed and playback stalled in guild ${guildId} — skipping to the next track`);
    const tracksLeft = live.queue.tracks.length;
    if (tracksLeft === 0) return;
    live.skip(1, false).catch((error: unknown) => log.warn(`Auto-skip after track error failed in guild ${guildId}: ${errorMessage(error)}`));
  }, ERROR_SKIP_DELAY_MS);
  timer.unref?.();
  errorSkipTimers.set(guildId, timer);
}

function clearTrackErrorNotice(guildId: string): void {
  lastTrackErrorNotice.delete(guildId);
}

function requesterIdOf(track: Track): string | undefined {
  const requester = track.requester as { id?: unknown } | string | null | undefined;
  if (!requester) return undefined;
  if (typeof requester === "string") return requester;
  return typeof requester.id === "string" ? requester.id : undefined;
}

async function onReady(ready: Client<true>, client: BotClient): Promise<void> {
  log.info(`Logged in as ${ready.user.tag} (${ready.user.id})`);
  try {
    await client.lavalink.init({ id: ready.user.id, username: ready.user.username });
  } catch (error) {
    log.error(`Lavalink init failed: ${errorMessage(error)}`);
  }
  try {
    ready.user.setPresence({
      activities: [{ name: client.config.discord.status ?? "/play", type: ActivityType.Listening }],
      status: "online",
    });
  } catch (error) {
    log.warn(`Could not set presence: ${errorMessage(error)}`);
  }
  try {
    await syncApplicationCommands(client);
  } catch (error) {
    log.error(`Could not register slash commands: ${errorMessage(error)}`);
  }
}

async function onChannelDelete(channel: NonThreadGuildBasedChannel | { id: string; guild?: unknown; isDMBased?: () => boolean }, client: BotClient): Promise<void> {
  if (typeof channel.isDMBased === "function" && channel.isDMBased()) return;
  for (const player of [...client.lavalink.players.values()]) {
    if (player.voiceChannelId === channel.id) {
      log.info(`Voice channel ${channel.id} was deleted — destroying player ${player.guildId}`);
      await player.destroy("ChannelDeleted", false).catch((error: unknown) => {
        log.warn(`Destroy after channel delete failed: ${errorMessage(error)}`);
      });
      continue;
    }
    if (player.textChannelId === channel.id) {
      player.textChannelId = null;
      player.setData("panel", undefined);
    }
  }
}

async function onGuildDelete(guild: Guild, client: BotClient): Promise<void> {
  const player = client.lavalink.getPlayer(guild.id);
  if (!player) return;
  log.info(`Removed from guild ${guild.id} — destroying player`);
  clearEmptyLeave(client, guild.id);
  await player.destroy("GuildDeleted", true).catch((error: unknown) => {
    log.warn(`Destroy after guild delete failed: ${errorMessage(error)}`);
  });
}

export function registerEvents(client: BotClient): void {
  client.once(Events.ClientReady, (ready) => {
    void onReady(ready, client);
  });

  client.on(Events.Raw, (data) => {
    if (data && typeof data === "object" && "t" in (data as Record<string, unknown>)) {
      void client.lavalink.sendRawData(data as never).catch((error: unknown) => {
        log.debug(`sendRawData failed: ${errorMessage(error)}`);
      });
    }
  });

  client.on(Events.ChannelDelete, (channel) => {
    void onChannelDelete(channel as NonThreadGuildBasedChannel, client).catch((error: unknown) => {
      log.warn(`Channel delete handling failed: ${errorMessage(error)}`);
    });
  });

  client.on(Events.GuildDelete, (guild) => {
    void onGuildDelete(guild, client);
  });

  client.on(Events.Error, (error) => {
    log.error(`Discord client error: ${errorMessage(error)}`);
  });

  client.rest.on("rateLimited", (info) => {
    log.debug(`Rate limited on ${info.route} (timeout ${info.timeToReset}ms)`);
  });

  const manager = client.lavalink;

  manager.on("trackStart", (player, track) => {
    if (!track) return;
    clearErrorSkip(player.guildId);
    player.setData("skipVotes", []);
    rememberTrack(player, track);
    const requesterId = requesterIdOf(track);
    if (requesterId && requesterId !== client.user?.id && requesterId !== "autoplay") {
      try {
        client.db.recordPlayed(requesterId, player.guildId, trackToSaved(track));
      } catch (error) {
        log.warn(`Could not record history: ${errorMessage(error)}`);
      }
    }
    log.info(`Now playing "${track.info.title}" in guild ${player.guildId}`);
    const upcoming = player.queue.tracks.slice(0, 3);
    for (const next of upcoming) warmPlayback(next.info.uri);
    if (upcoming.length === 0) {
      void prefillAutoplay(manager, player, track, AUTOPLAY_REQUESTER, client.config).catch((error: unknown) => {
        log.debug(`Autoplay prefill failed: ${errorMessage(error)}`);
      });
    }
    void refreshPlayerPanel(client, player).catch((error: unknown) => {
      log.warn(`Panel refresh failed: ${errorMessage(error)}`);
    });
  });

  // Stream URLs go stale after a while (403). Re-run the next track's lookup
  // shortly before the current one ends so the hand-over uses a fresh URL.
  manager.on("playerUpdate", (_oldPlayer, player) => {
    const current = player.queue.current;
    const next = player.queue.tracks[0];
    if (!current || !next) return;
    const duration = current.info.duration ?? 0;
    if (duration <= 0) return;
    const remaining = duration - player.position;
    if (remaining < 0 || remaining > REFRESH_NEXT_BEFORE_END_MS) return;
    const marker = `${next.info.identifier ?? ""}|${next.info.uri ?? ""}`;
    if (player.getData<string>(REFRESH_NEXT_MARKER) === marker) return;
    player.setData(REFRESH_NEXT_MARKER, marker);
    warmPlayback(next.info.uri, { force: true });
  });

  manager.on("queueEnd", (player) => {
    log.debug(`Queue ended in guild ${player.guildId}`);
    void clearPlayerPanel(client, player, "Queue ended", "Add more music with `/play`, get ideas with `/suggest`, or turn on autoplay.")
      .catch((error: unknown) => log.warn(`Queue end panel update failed: ${errorMessage(error)}`))
      .finally(() => scheduleEmptyLeave(client, player));
  });

  manager.on("trackError", (player, track, payload) => {
    const title = track ? cleanLabel(track.info.title, 60) : "unknown track";
    const reason = payload?.exception?.message ?? "unknown error";
    log.warn(`Track error in guild ${player.guildId} (${title}): ${reason}`);
    scheduleErrorSkip(client, player, track);
    const now = Date.now();
    if (now - (lastTrackErrorNotice.get(player.guildId) ?? 0) < TRACK_ERROR_NOTICE_MS) return;
    lastTrackErrorNotice.set(player.guildId, now);
    void resolveSendableChannel(client, player.textChannelId)
      .then((channel) => {
        if (!channel) return;
        return channel.send({
          embeds: [errorEmbed(`Couldn't play **${title}**: ${cleanLabel(reason, 200)}`, "Track failed")],
        });
      })
      .catch((error: unknown) => log.warn(`Could not report track error: ${errorMessage(error)}`));
  });

  manager.on("trackStuck", (player, track, payload) => {
    const title = track ? cleanLabel(track.info.title, 60) : "unknown track";
    log.warn(`Track stuck in guild ${player.guildId} (${title}) after ${payload?.thresholdMs ?? "?"}ms`);
  });

  manager.on("playerDestroy", (player, reason) => {
    clearEmptyLeave(client, player.guildId);
    clearTrackErrorNotice(player.guildId);
    clearErrorSkip(player.guildId);
    if (reason === "TrackErrorMaxTracksErroredPerTime" || reason === "TrackStuckMaxTracksStuckPerTime") {
      void clearPlayerPanel(client, player, "Playback stopped", "Tracks kept failing to play, so I left the voice channel. Use `/play` to try again.")
        .catch((error: unknown) => log.warn(`Panel update failed: ${errorMessage(error)}`));
    }
  });

  manager.nodeManager.on("connect", (node) => {
    log.info(`Lavalink node "${node.id}" connected`);
  });
  manager.nodeManager.on("disconnect", (node, reason) => {
    log.warn(`Lavalink node "${node.id}" disconnected: ${reason?.code ?? "unknown"} ${reason?.reason ?? ""}`.trim());
  });
  manager.nodeManager.on("reconnecting", (node) => {
    log.warn(`Lavalink node "${node.id}" reconnecting…`);
  });
  manager.nodeManager.on("error", (node, error) => {
    log.error(`Lavalink node "${node.id}" error: ${errorMessage(error)}`);
  });
}
