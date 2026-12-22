import { EmbedBuilder } from "discord.js";
import type { Player, Track } from "lavalink-client";
import { getActiveFilter, FILTER_LABELS } from "../../music/filters.js";
import { getFollowedPlaylist } from "../../music/follow.js";
import { formatDuration, formatLongDuration, progressBar } from "../../utils/duration.js";
import { cleanLabel, pluralize, safeHttpUrl, truncate } from "../../utils/format.js";
import { platformLabel } from "../../utils/source.js";

export const DEFAULT_COLOR = 0x8b5cf6;
export const SUCCESS_COLOR = 0x22c55e;
export const WARN_COLOR = 0xf59e0b;
export const ERROR_COLOR = 0xef4444;
export const INFO_COLOR = 0x38bdf8;

export function baseEmbed(color = DEFAULT_COLOR): EmbedBuilder {
  return new EmbedBuilder().setColor(color);
}

export function successEmbed(message: string, title = "Done"): EmbedBuilder {
  return baseEmbed(SUCCESS_COLOR).setTitle(title).setDescription(message);
}

export function errorEmbed(message: string, title = "Something went wrong"): EmbedBuilder {
  return baseEmbed(ERROR_COLOR).setTitle(title).setDescription(message);
}

export function warnEmbed(message: string, title = "Heads up"): EmbedBuilder {
  return baseEmbed(WARN_COLOR).setTitle(title).setDescription(message);
}

export function infoEmbed(title: string, message: string): EmbedBuilder {
  return baseEmbed(INFO_COLOR).setTitle(title).setDescription(message);
}

export function requesterMention(track: Track | null | undefined, botId?: string): string {
  const requester = track?.requester as { id?: string; username?: string } | undefined;
  if (!requester?.id) return "Unknown";
  if (botId && requester.id === botId) return "Autoplay";
  return `<@${requester.id}>`;
}

export function requesterId(track: Track | null | undefined): string | undefined {
  const requester = track?.requester as { id?: string } | undefined;
  return typeof requester?.id === "string" ? requester.id : undefined;
}

export function trackLink(track: Pick<Track, "info">, maxLength = 60): string {
  const url = safeHttpUrl(track.info.uri);
  const title = cleanLabel(track.info.title, maxLength);
  return url ? `[${title}](${url})` : title;
}

export function trackDurationLabel(track: Pick<Track, "info">): string {
  return track.info.isStream || !track.info.duration ? "LIVE" : formatDuration(track.info.duration);
}

export function queueTracks(player: Player): Track[] {
  return player.queue.tracks as Track[];
}

export function remainingQueueDuration(player: Player): number {
  const current = player.queue.current;
  const currentRemaining = current && !current.info.isStream
    ? Math.max(0, current.info.duration - Math.max(0, player.position ?? 0))
    : 0;
  const upcoming = queueTracks(player).reduce((total, track) => total + (track.info.isStream ? 0 : track.info.duration), 0);
  return currentRemaining + upcoming;
}

export function buildNowPlayingEmbed(player: Player, color = DEFAULT_COLOR, botId?: string): EmbedBuilder {
  const current = player.queue.current;
  if (!current) {
    return baseEmbed(color)
      .setTitle("Nothing is playing")
      .setDescription("Use `/play` with a song name or link to start the music.");
  }

  const info = current.info;
  const embed = baseEmbed(color)
    .setAuthor({ name: "Now Playing" })
    .setTitle(cleanLabel(info.title, 110));
  const url = safeHttpUrl(info.uri);
  if (url) embed.setURL(url);
  const artwork = safeHttpUrl(info.artworkUrl);
  if (artwork) embed.setThumbnail(artwork);

  if (info.isStream || !info.duration) {
    embed.setDescription(`🔴 **LIVE** • ${platformLabel(info.sourceName)}`);
  } else {
    const position = Math.min(Math.max(0, player.position ?? 0), info.duration);
    const percent = Math.min(100, Math.round((position / info.duration) * 100));
    const stateIcon = player.paused ? "⏸️" : "▶️";
    embed.setDescription(
      `${progressBar(position, info.duration, 22)}\n${stateIcon} \`${formatDuration(position)} / ${formatDuration(info.duration)}\` • **${percent}%**`,
    );
  }

  embed.addFields(
    { name: "Artist", value: cleanLabel(info.author || "Unknown", 80), inline: true },
    { name: "Requested by", value: requesterMention(current, botId), inline: true },
    { name: "Source", value: platformLabel(info.sourceName), inline: true },
    { name: "Volume", value: `${player.volume}%`, inline: true },
    { name: "Loop", value: loopLabel(player.repeatMode), inline: true },
    { name: "Autoplay", value: player.getData("autoplay") ? "On" : "Off", inline: true },
    { name: "Filter", value: FILTER_LABELS[getActiveFilter(player)], inline: true },
  );

  const upcomingList = queueTracks(player);
  const upcoming = upcomingList.length;
  const previous = player.queue.previous.length;
  const followed = getFollowedPlaylist(player);
  let upNextText: string;
  if (upcoming > 0) {
    upNextText = upcomingList
      .slice(0, 3)
      .map((track, index) => `**${index + 1}.** ${trackLink(track, 48)} • ${cleanLabel(track.info.author, 28)} \`${trackDurationLabel(track)}\``)
      .join("\n");
    if (upcoming > 3) upNextText += `\n…and ${pluralize(upcoming - 3, "more track")}`;
  } else if (player.getData("autoplay")) {
    upNextText = followed
      ? `Nothing new in **${cleanLabel(followed.name, 40)}** yet — I'll pick a similar song automatically when this one ends.`
      : "Queue is empty — I'll pick a similar song automatically when this one ends.";
  } else {
    upNextText = "Queue is empty. Add songs with `/play`, or hit ✨ Suggest for ideas.";
  }
  embed.addFields({ name: "Up next", value: truncate(upNextText, 1024) });

  const footerBits = [
    `Queue: ${pluralize(upcoming, "track")}`,
    `Remaining: ${formatLongDuration(remainingQueueDuration(player))}`,
    previous > 0 ? `History: ${previous}` : "",
    followed ? `Following: ${cleanLabel(followed.name, 34)}` : "",
  ].filter(Boolean);
  embed.setFooter({ text: footerBits.join(" • ") });
  return embed;
}

export function buildSuggestionsEmbed(source: Track, tracks: Track[], color = DEFAULT_COLOR): EmbedBuilder {
  const lines = tracks.map(
    (track, index) =>
      `**${index + 1}.** ${trackLink(track, 52)} • ${cleanLabel(track.info.author, 30)} \`${trackDurationLabel(track)}\``,
  );
  return baseEmbed(color)
    .setTitle("✨ Suggestions for you")
    .setDescription(truncate(`More like ${trackLink(source, 60)}:\n\n${lines.join("\n")}`, 4000))
    .setFooter({ text: "Pick one from the menu to queue it — or queue them all." });
}

export function loopLabel(mode: Player["repeatMode"]): string {
  if (mode === "track") return "Track";
  if (mode === "queue") return "Queue";
  return "Off";
}

export interface QueuePage {
  embed: EmbedBuilder;
  page: number;
  totalPages: number;
  totalTracks: number;
  pageSize: number;
}

export function buildQueueEmbed(
  player: Player,
  requestedPage: number,
  pageSize = 10,
  color = DEFAULT_COLOR,
  botId?: string,
): QueuePage {
  const current = player.queue.current;
  const upcoming = queueTracks(player);
  const totalPages = Math.max(1, Math.ceil(upcoming.length / pageSize));
  const page = Math.min(totalPages, Math.max(1, Math.floor(requestedPage) || 1));
  const start = (page - 1) * pageSize;
  const slice = upcoming.slice(start, start + pageSize);

  const embed = baseEmbed(color).setTitle("Music Queue");

  if (current) {
    embed.addFields({
      name: "Now playing",
      value: `${trackLink(current, 55)} • ${cleanLabel(current.info.author, 35)} \`${trackDurationLabel(current)}\` • ${requesterMention(current, botId)}`,
    });
  }

  if (slice.length === 0) {
    embed.setDescription(upcoming.length === 0 ? "The queue is empty. Add songs with `/play`." : "No tracks on this page.");
  } else {
    const lines = slice.map((track, offset) => {
      const number = start + offset + 1;
      return `**${number}.** ${trackLink(track, 50)} • ${cleanLabel(track.info.author, 30)} \`${trackDurationLabel(track)}\` • ${requesterMention(track, botId)}`;
    });
    embed.setDescription(truncate(lines.join("\n"), 4000));
  }

  const upcomingDuration = upcoming.reduce((total, track) => total + (track.info.isStream ? 0 : track.info.duration), 0);
  embed.addFields(
    { name: "Up next", value: `${pluralize(upcoming.length, "track")} • ${formatLongDuration(upcomingDuration)}`, inline: true },
    { name: "Now", value: current ? `${cleanLabel(current.info.title, 40)}` : "Idle", inline: true },
  );
  embed.setFooter({ text: `Page ${page} of ${totalPages}` });

  return { embed, page, totalPages, totalTracks: upcoming.length, pageSize };
}

export function buildTrackAddedEmbed(
  tracks: Track[],
  playlist: { name?: string; author?: string; type?: string } | undefined,
  color = DEFAULT_COLOR,
): EmbedBuilder {
  if (playlist && tracks.length > 1) {
    const first = tracks[0];
    const totalDuration = tracks.reduce((total, track) => total + (track.info.isStream ? 0 : track.info.duration), 0);
    return successEmbed(
      `Added **${pluralize(tracks.length, "track")}** from **${cleanLabel(playlist.name ?? "playlist", 60)}**${playlist.author ? ` by **${cleanLabel(playlist.author, 40)}**` : ""}.\nTotal length: **${formatLongDuration(totalDuration)}**${first ? `\nFirst up: ${trackLink(first, 55)}` : ""}`,
      "Playlist queued",
    ).setColor(color);
  }
  const track = tracks[0];
  if (!track) return infoEmbed("Nothing added", "No tracks were added.");
  return successEmbed(
    `${trackLink(track, 70)}\nby **${cleanLabel(track.info.author, 50)}** • \`${trackDurationLabel(track)}\` • ${platformLabel(track.info.sourceName)}`,
    tracks.length === 1 ? "Added to queue" : `Added ${tracks.length} tracks`,
  ).setColor(color);
}

export function buildHelpEmbed(prefix: string, color = DEFAULT_COLOR): EmbedBuilder {
  return baseEmbed(color).setTitle("Sada-e-Dil • Command Guide").setDescription(
    [
      `Use \`/${prefix}\` to get started. Everything is slash-command driven and works in any voice channel.`,
      "",
      "**Playback** — `/play` `/search` `/pause` `/resume` `/skip` `/previous` `/stop` `/disconnect` `/seek` `/forward` `/rewind` `/replay` `/volume` `/nowplaying` `/tts`",
      "",
      "**Queue** — `/queue` `/loop` `/shuffle` `/autoplay` `/remove` `/move` `/jump` `/clear` `/stay` `/radio` `/follow` `/suggest`",
      "",
      "The now-playing panel has buttons for seeking (⏪ / ⏩ ±15s and the Jump to a time menu), volume, loop, autoplay and suggestions.",
      "",
      "**Sound & lyrics** — `/filter` `/lyrics`",
      "",
      "**Library** — `/favorite` `/playlist` `/history` `/grab`",
      "",
      "**Server** — `/settings` `/stats` `/help` `/invite`",
    ].join("\n"),
  );
}
