import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  type Interaction,
} from "discord.js";
import type { Player, Track } from "lavalink-client";
import { formatDuration } from "../../utils/duration.js";
import { cleanLabel, truncate } from "../../utils/format.js";
import { loopLabel } from "./embeds.js";

export function playerButtonId(control: string, guildId: string): string {
  return `cd:p:${control}:${guildId}`;
}

export function queueButtonId(action: string, guildId: string, page = 1): string {
  return `cd:q:${action}:${guildId}:${page}`;
}

export function searchButtonId(action: string, sessionId: string): string {
  return `cd:s:${action}:${sessionId}`;
}

export function searchSelectId(sessionId: string): string {
  return `cd:s:pick:${sessionId}`;
}

export function lyricsButtonId(sessionId: string, page: number): string {
  return `cd:l:page:${sessionId}:${page}`;
}

export function playlistSelectId(sessionId: string): string {
  return `cd:pl:pick:${sessionId}`;
}

function sourceName(url: string): string {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "source";
  }
  if (host.includes("music.youtube")) return "YouTube Music";
  if (host.includes("youtube") || host.includes("youtu.be")) return "YouTube";
  if (host.includes("spotify")) return "Spotify";
  if (host.includes("music.apple") || host.includes("apple.com")) return "Apple Music";
  if (host.includes("deezer")) return "Deezer";
  if (host.includes("soundcloud")) return "SoundCloud";
  if (host.includes("tidal")) return "Tidal";
  if (host.includes("amazon")) return "Amazon Music";
  if (host.includes("bandcamp")) return "Bandcamp";
  if (host.includes("twitch")) return "Twitch";
  return "source";
}

function isHttpUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}

export function sourceLinkRow(track: Track | null | undefined): ActionRowBuilder<ButtonBuilder> | null {
  if (!track) return null;
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (isHttpUrl(track.info.uri)) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel(`Open on ${sourceName(track.info.uri)}`)
        .setURL(track.info.uri)
        .setStyle(ButtonStyle.Link),
    );
  }
  const search = encodeURIComponent(`${track.info.title} ${track.info.author}`.trim()).slice(0, 400);
  if (search) {
    row.addComponents(
      new ButtonBuilder()
        .setLabel("Find on YouTube")
        .setURL(`https://www.youtube.com/results?search_query=${search}`)
        .setStyle(ButtonStyle.Link),
    );
  }
  return row.components.length > 0 ? row : null;
}

export function seekSelectId(guildId: string): string {
  return playerButtonId("seek", guildId);
}

export interface SeekOption {
  label: string;
  description: string;
  value: string;
}

const MAX_SEEK_OPTIONS = 25;

export function buildSeekOptions(durationMs: number): SeekOption[] {
  if (!Number.isFinite(durationMs) || durationMs <= 5000) return [];
  let stepMs: number;
  if (durationMs <= 2 * 60_000) stepMs = 10_000;
  else if (durationMs <= 5 * 60_000) stepMs = 15_000;
  else if (durationMs <= 10 * 60_000) stepMs = 30_000;
  else if (durationMs <= 30 * 60_000) stepMs = 60_000;
  else stepMs = Math.max(60_000, Math.round(durationMs / 24 / 15_000) * 15_000);

  const targets: number[] = [];
  for (let t = stepMs; t < durationMs && targets.length < MAX_SEEK_OPTIONS - 1; t += stepMs) {
    targets.push(t);
  }

  const options: SeekOption[] = [
    { label: "0:00 • Restart", description: "Start this track from the beginning", value: "0" },
  ];
  for (const target of targets) {
    const label = formatDuration(target);
    const percent = Math.round((target / durationMs) * 100);
    options.push({
      label: `▶ ${label}`,
      description: `Jump to ${label} (${percent}% through)`,
      value: String(target),
    });
  }
  return options;
}

export function buildPlayerPanelComponents(player: Player): ActionRowBuilder<ButtonBuilder>[] {
  const guildId = player.guildId;
  const paused = player.paused;
  const loop = player.repeatMode;
  const current = player.queue.current;
  const volume = player.volume ?? 100;
  const autoplayOn = Boolean(player.getData("autoplay"));
  const seekable = Boolean(current && !current.info.isStream && current.info.isSeekable !== false && current.info.duration > 0);

  const transportRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(playerButtonId("prev", guildId))
      .setLabel("Prev")
      .setEmoji("⏮️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.queue.previous.length === 0),
    new ButtonBuilder()
      .setCustomId(playerButtonId("pp", guildId))
      .setLabel(paused ? "Resume" : "Pause")
      .setEmoji(paused ? "▶️" : "⏸️")
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(playerButtonId("skip", guildId))
      .setLabel("Skip")
      .setEmoji("⏭️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(playerButtonId("stop", guildId))
      .setLabel("Stop")
      .setEmoji("⏹️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(playerButtonId("loop", guildId))
      .setLabel(`Loop: ${loopLabel(loop)}`)
      .setEmoji("🔁")
      .setStyle(loop === "off" ? ButtonStyle.Secondary : ButtonStyle.Success),
  );

  const seekRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(playerButtonId("back15", guildId))
      .setLabel("−15s")
      .setEmoji("⏪")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!seekable),
    new ButtonBuilder()
      .setCustomId(playerButtonId("fwd15", guildId))
      .setLabel("+15s")
      .setEmoji("⏩")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!seekable),
    new ButtonBuilder()
      .setCustomId(playerButtonId("shuffle", guildId))
      .setLabel("Shuffle")
      .setEmoji("🔀")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(player.queue.tracks.length < 2),
    new ButtonBuilder()
      .setCustomId(playerButtonId("queue", guildId))
      .setLabel("Queue")
      .setEmoji("📜")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(playerButtonId("autoplay", guildId))
      .setLabel(autoplayOn ? "Autoplay: On" : "Autoplay: Off")
      .setEmoji("♾️")
      .setStyle(autoplayOn ? ButtonStyle.Success : ButtonStyle.Secondary),
  );

  const seekOptions = seekable && current ? buildSeekOptions(current.info.duration) : [];
  const seekMenu = new StringSelectMenuBuilder()
    .setCustomId(seekSelectId(guildId))
    .setMinValues(1)
    .setMaxValues(1);
  if (seekOptions.length > 0) {
    seekMenu.setPlaceholder("⏱️ Jump to a time in this track…").addOptions(seekOptions);
  } else {
    seekMenu.setPlaceholder("Seeking isn't available for this track").setDisabled(true).addOptions({
      label: "Unavailable",
      value: "unavailable",
    });
  }
  const jumpRow = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(seekMenu);

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(playerButtonId("grab", guildId))
      .setLabel("Favorite")
      .setEmoji("❤️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(playerButtonId("lyrics", guildId))
      .setLabel("Lyrics")
      .setEmoji("📝")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(playerButtonId("suggest", guildId))
      .setLabel("Suggest")
      .setEmoji("✨")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(playerButtonId("vol-", guildId))
      .setLabel("Vol −")
      .setEmoji("🔉")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(volume <= 0),
    new ButtonBuilder()
      .setCustomId(playerButtonId("vol+", guildId))
      .setLabel("Vol +")
      .setEmoji("🔊")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(volume >= 1000),
  );

  const footerRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(playerButtonId("disconnect", guildId))
      .setLabel("Leave")
      .setEmoji("🚪")
      .setStyle(ButtonStyle.Danger),
  );
  const links = sourceLinkRow(current);
  if (links) for (const button of links.components) footerRow.addComponents(button);

  return [transportRow, seekRow, jumpRow as unknown as ActionRowBuilder<ButtonBuilder>, actionRow, footerRow];
}

export function buildSuggestionComponents(
  sessionId: string,
  tracks: Track[],
  guildId: string,
): (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[] {
  const options = tracks.slice(0, 25).map((track, index) => ({
    label: truncate(`${index + 1}. ${track.info.title}`, 100),
    description: truncate(
      `${cleanLabel(track.info.author, 40)} • ${track.info.isStream ? "LIVE" : formatDuration(track.info.duration)}`,
      100,
    ),
    value: String(index),
  }));

  const select = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(searchSelectId(sessionId))
      .setPlaceholder("Pick a suggestion to add to the queue")
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options),
  );

  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(searchButtonId("top", sessionId))
      .setLabel("Play first suggestion")
      .setEmoji("▶️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(searchButtonId("all", sessionId))
      .setLabel("Queue all")
      .setEmoji("➕")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(playerButtonId("suggest", guildId))
      .setLabel("More like this")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(searchButtonId("cancel", sessionId))
      .setLabel("Close")
      .setStyle(ButtonStyle.Secondary),
  );

  return [select, buttons];
}

export function buildStoppedPlayerComponents(): ActionRowBuilder<ButtonBuilder>[] {
  return [];
}

export function buildQueueComponents(
  guildId: string,
  page: number,
  totalPages: number,
  totalTracks: number,
): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(queueButtonId("page", guildId, page - 1))
        .setLabel("Previous")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(queueButtonId("page", guildId, page + 1))
        .setLabel("Next")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages),
      new ButtonBuilder()
        .setCustomId(queueButtonId("shuffle", guildId, page))
        .setLabel("Shuffle queue")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(totalTracks < 2),
    ),
  ];
}

export function buildSearchComponents(
  sessionId: string,
  tracks: Track[],
): (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[] {
  const options = tracks.slice(0, 25).map((track, index) => ({
    label: truncate(`${index + 1}. ${track.info.title}`, 100),
    description: truncate(
      `${cleanLabel(track.info.author, 40)} • ${track.info.isStream ? "LIVE" : formatDuration(track.info.duration)}`,
      100,
    ),
    value: String(index),
  }));

  const select = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(searchSelectId(sessionId))
      .setPlaceholder("Choose a track to play now")
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options),
  );

  const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(searchButtonId("top", sessionId))
      .setLabel("Play top result")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(searchButtonId("all", sessionId))
      .setLabel("Queue all results")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(searchButtonId("cancel", sessionId))
      .setLabel("Cancel")
      .setStyle(ButtonStyle.Secondary),
  );

  return [select, buttons];
}

export function buildPlaylistComponents(
  sessionId: string,
  tracks: Track[],
  sourceUrl?: string,
): (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[] {
  const rows: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[] = [];

  const options = tracks.slice(0, 25).map((track, index) => ({
    label: truncate(`${index + 1}. ${track.info.title}`, 100),
    description: truncate(
      `${cleanLabel(track.info.author, 40)} • ${track.info.isStream ? "LIVE" : formatDuration(track.info.duration)}`,
      100,
    ),
    value: String(index),
  }));

  rows.push(
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(playlistSelectId(sessionId))
        .setPlaceholder("Pick a track from this playlist to play next")
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(options),
    ),
  );

  if (isHttpUrl(sourceUrl)) {
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setLabel(`Open playlist on ${sourceName(sourceUrl)}`)
          .setURL(sourceUrl)
          .setStyle(ButtonStyle.Link),
      ),
    );
  }

  return rows;
}

export function buildLyricsComponents(
  sessionId: string,
  page: number,
  totalPages: number,
): ActionRowBuilder<ButtonBuilder>[] {
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(lyricsButtonId(sessionId, page - 1))
        .setLabel("Previous page")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(lyricsButtonId(sessionId, page + 1))
        .setLabel("Next page")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages),
    ),
  ];
}

export function isButtonInteraction(interaction: Interaction): interaction is Interaction & { customId: string; isButton(): true } {
  return interaction.isButton();
}
