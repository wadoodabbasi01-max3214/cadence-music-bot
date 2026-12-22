import { MessageFlags, type AnySelectMenuInteraction, type ButtonInteraction } from "discord.js";
import type { Player, Track } from "lavalink-client";
import type { BotClient } from "./client.js";
import { ensureSameVoice, requirePlayer, getOrCreatePlayer } from "../music/controller.js";
import { enqueueTracks } from "../music/playback.js";
import { getLyricsForTrack } from "../music/lyrics.js";
import { clearEmptyLeave, clearPlayerPanel, refreshPlayerPanel, scheduleEmptyLeave } from "./ui/panel.js";
import { buildLyricsComponents, buildPlayerPanelComponents, buildQueueComponents, buildSuggestionComponents } from "./ui/components.js";
import { lyricsPages, buildLyricsPageEmbed } from "./ui/lyrics.js";
import { buildNowPlayingEmbed, buildQueueEmbed, buildSuggestionsEmbed, buildTrackAddedEmbed, baseEmbed, errorEmbed, successEmbed, infoEmbed, trackLink } from "./ui/embeds.js";
import { trackToSaved } from "../services/database.js";
import { clearFollowedPlaylist } from "../music/follow.js";
import { buildSuggestions } from "../music/suggest.js";
import { clamp, formatDuration } from "../utils/duration.js";
import { cleanLabel } from "../utils/format.js";
import { errorMessage, isUserError } from "../utils/errors.js";
import { logger } from "../logger.js";

const log = logger.child("components");

type ComponentInteraction = ButtonInteraction | AnySelectMenuInteraction;

function parseParts(customId: string, expected: number): string[] | null {
  const parts = customId.split(":");
  return parts.length === expected ? parts : null;
}

async function replyError(interaction: ComponentInteraction, message: string): Promise<void> {
  const embed = errorEmbed(message, "Can't do that");
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ embeds: [embed], components: [] });
    } else {
      await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
  } catch (error) {
    log.warn(`Could not send component error reply: ${errorMessage(error)}`);
  }
}

function componentError(error: unknown): string {
  if (isUserError(error)) return error.message;
  log.warn(`Component handler failed: ${errorMessage(error)}`);
  return "Something went wrong handling that. Try the slash command instead.";
}

function idleEmbed(message: string) {
  return baseEmbed().setTitle("Player idle").setDescription(message);
}

async function panelMessage(player: Player, client: BotClient, notice?: string) {
  const embed = buildNowPlayingEmbed(player, client.config.embedColor, client.user?.id);
  if (notice) {
    embed.setFooter({ text: notice });
  }
  return { embeds: [embed], components: buildPlayerPanelComponents(player) };
}

export async function handleComponentInteraction(
  interaction: ComponentInteraction,
  client: BotClient,
): Promise<void> {
  const customId = interaction.customId;
  try {
    if (customId.startsWith("cd:p:")) return await handlePlayerControl(interaction, client, customId);
    if (customId.startsWith("cd:q:")) return await handleQueueComponent(interaction, client, customId);
    if (customId.startsWith("cd:s:")) return await handleSearchComponent(interaction, client, customId);
    if (customId.startsWith("cd:l:")) return await handleLyricsComponent(interaction, client, customId);
    if (customId.startsWith("cd:pl:")) return await handlePlaylistComponent(interaction, client, customId);
    await replyError(interaction, "That button is no longer available.");
  } catch (error) {
    await replyError(interaction, componentError(error));
  }
}

async function handlePlayerControl(
  interaction: ComponentInteraction,
  client: BotClient,
  customId: string,
): Promise<void> {
  const parsed = parseParts(customId, 4);
  if (!parsed) {
    await replyError(interaction, "That button is no longer available.");
    return;
  }
  const control = parsed[2] ?? "";
  const guildId = parsed[3] ?? "";
  if (!control || !guildId) {
    await replyError(interaction, "That button is no longer available.");
    return;
  }
  if (interaction.guildId && interaction.guildId !== guildId) {
    await replyError(interaction, "That control belongs to another server.");
    return;
  }

  let player: Player;
  try {
    player = requirePlayer(client, guildId);
  } catch {
    await interaction.update({
      embeds: [idleEmbed("The player is gone. Use `/play` to start the music again.")],
      components: [],
    });
    return;
  }

  // Info-only controls: no DJ rights needed.
  if (control === "grab") {
    const track = player.queue.current;
    if (!track) throw new Error("Nothing is playing right now.");
    const { added } = client.db.addFavorite(interaction.user.id, trackToSaved(track));
    await interaction.reply({
      embeds: [
        added
          ? successEmbed(`${trackLink(track, 70)} was saved to your favorites. View them with \`/favorite list\`.`)
          : infoEmbed("Already saved", `${trackLink(track, 70)} is already in your favorites.`),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (control === "queue") {
    await ensureSameVoice(client, interaction, player);
    const page = buildQueueEmbed(player, 1, 10, client.config.embedColor, client.user?.id);
    await interaction.reply({
      embeds: [page.embed],
      components: buildQueueComponents(guildId, page.page, page.totalPages, page.totalTracks),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (control === "suggest") {
    if (!player.queue.current) throw new Error("Nothing is playing right now.");
    const editOrigin = Boolean(interaction.message?.flags?.has(MessageFlags.Ephemeral));
    if (!editOrigin) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const track = player.queue.current;
    const tracks = await buildSuggestions(client.lavalink, player, interaction.user);
    if (tracks.length === 0) {
      const payload = {
        embeds: [errorEmbed("Couldn't find suggestions right now — try again in a moment.")],
        components: [],
      };
      if (editOrigin) await interaction.update(payload);
      else await interaction.editReply(payload);
      return;
    }
    const sessionId = client.searchSessions.create({
      userId: interaction.user.id,
      guildId,
      query: `Suggestions for ${track.info.title}`,
      tracks,
      createdAt: Date.now(),
    });
    const payload = {
      embeds: [buildSuggestionsEmbed(track, tracks, client.config.embedColor)],
      components: buildSuggestionComponents(sessionId, tracks, guildId),
    };
    if (editOrigin) await interaction.update(payload);
    else await interaction.editReply(payload);
    return;
  }

  if (control === "lyrics") {
    await ensureSameVoice(client, interaction, player);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const track = player.queue.current;
    if (!track) throw new Error("Nothing is playing right now.");
    const doc = await getLyricsForTrack(player, track, client.config);
    if (!doc) {
      await interaction.editReply({
        embeds: [errorEmbed(`No lyrics found for **${cleanLabel(track.info.title, 60)}**.`)],
      });
      return;
    }
    const pages = lyricsPages(doc);
    const sessionId = client.lyricsSessions.create({
      userId: interaction.user.id,
      guildId,
      doc,
      createdAt: Date.now(),
    });
    await interaction.editReply({
      embeds: [buildLyricsPageEmbed(doc, track, 0, pages, client.config.embedColor)],
      components: pages.length > 1 ? buildLyricsComponents(sessionId, 1, pages.length) : [],
    });
    return;
  }

  // Everything else controls playback and needs DJ rights.
  await ensureSameVoice(client, interaction, player, { requireDj: true });

  switch (control) {
    case "prev": {
      const previous = await player.queue.shiftPrevious();
      if (!previous) throw new Error("There is no previous track in the history.");
      const current = player.queue.current;
      if (current) await player.queue.add(current, 0);
      await player.queue.add(previous, 0);
      if (current) await player.skip(1, false);
      else await player.play();
      await interaction.update(await panelMessage(player, client, `Back to ${cleanLabel(previous.info.title, 50)}`));
      return;
    }
    case "pp": {
      if (player.paused) await player.resume();
      else await player.pause();
      await interaction.update(await panelMessage(player, client));
      return;
    }
    case "skip": {
      player.setData("skipVotes", []);
      await player.skip(1, false);
      await interaction.update(await panelMessage(player, client, "Skipped"));
      return;
    }
    case "stop": {
      clearFollowedPlaylist(player);
      await player.stopPlaying(true, false);
      await clearPlayerPanel(client, player, "Playback stopped", "Use `/play` to start the music again.");
      scheduleEmptyLeave(client, player);
      await interaction.update({
        embeds: [idleEmbed("Playback stopped. Use `/play` to start the music again.")],
        components: [],
      });
      return;
    }
    case "loop": {
      const mode = player.repeatMode === "off" ? "queue" : player.repeatMode === "queue" ? "track" : "off";
      player.setRepeatMode(mode);
      await interaction.update(await panelMessage(player, client, `Repeat: ${mode}`));
      return;
    }
    case "shuffle": {
      if (player.queue.tracks.length < 2) throw new Error("There need to be at least 2 upcoming tracks to shuffle.");
      await player.queue.shuffle();
      await interaction.update(await panelMessage(player, client, "Queue shuffled"));
      return;
    }
    case "autoplay": {
      const next = !player.getData("autoplay");
      player.setData("autoplay", next);
      client.db.updateGuildSettings(player.guildId, { autoplay: next });
      await interaction.update(await panelMessage(player, client, `Autoplay ${next ? "on" : "off"}`));
      return;
    }
    case "back15":
    case "fwd15": {
      const track = player.queue.current;
      if (!track) throw new Error("Nothing is playing right now.");
      if (track.info.isStream) throw new Error("Live streams can't be seeked.");
      const delta = control === "fwd15" ? 15_000 : -15_000;
      const target = clamp((player.position ?? 0) + delta, 0, Math.max(0, track.info.duration || 0));
      await player.seek(target);
      await interaction.update(
        await panelMessage(player, client, `${delta > 0 ? "Skipped ahead" : "Rewound"} to ${formatDuration(target)}`),
      );
      return;
    }
    case "vol-":
    case "vol+": {
      const level = clamp((player.volume ?? 100) + (control === "vol+" ? 10 : -10), 0, 1000);
      if (level === player.volume) throw new Error(control === "vol+" ? "Volume is already at maximum." : "Volume is already muted.");
      await player.setVolume(level);
      await interaction.update(await panelMessage(player, client, `Volume: ${level}%`));
      return;
    }
    case "seek": {
      if (!interaction.isStringSelectMenu()) throw new Error("Pick a time from the menu.");
      const track = player.queue.current;
      if (!track) throw new Error("Nothing is playing right now.");
      if (track.info.isStream) throw new Error("Live streams can't be seeked.");
      const requested = Number(interaction.values[0] ?? "");
      if (!Number.isFinite(requested) || requested < 0) throw new Error("Pick a time from the menu.");
      const target = clamp(requested, 0, Math.max(0, track.info.duration || requested));
      await player.seek(target);
      await interaction.update(await panelMessage(player, client, `⏱️ Jumped to ${formatDuration(target)}`));
      return;
    }
    case "disconnect": {
      clearEmptyLeave(client, player.guildId);
      await clearPlayerPanel(client, player, "Disconnected", "I left the voice channel. Use `/play` to bring me back.");
      await player.destroy("Button", true);
      await interaction.update({
        embeds: [idleEmbed("Disconnected. Use `/play` to bring the music back.")],
        components: [],
      });
      return;
    }
    default:
      await replyError(interaction, "That control is not recognised.");
  }
}

async function handleQueueComponent(
  interaction: ComponentInteraction,
  client: BotClient,
  customId: string,
): Promise<void> {
  const parts = customId.split(":");
  if (parts.length < 4) {
    await replyError(interaction, "That button is no longer available.");
    return;
  }
  const action = parts[2] ?? "";
  const guildId = parts[3] ?? "";
  const page = Number(parts[4] ?? "1") || 1;
  if (!guildId) {
    await replyError(interaction, "That button is no longer available.");
    return;
  }

  const player = requirePlayer(client, guildId);
  await ensureSameVoice(client, interaction, player);

  if (action === "page") {
    const result = buildQueueEmbed(player, page, 10, client.config.embedColor, client.user?.id);
    await interaction.update({
      embeds: [result.embed],
      components: buildQueueComponents(guildId, result.page, result.totalPages, result.totalTracks),
    });
    return;
  }

  if (action === "shuffle") {
    if (player.queue.tracks.length < 2) throw new Error("There need to be at least 2 upcoming tracks to shuffle.");
    await player.queue.shuffle();
    await refreshPlayerPanel(client, player).catch(() => undefined);
    const result = buildQueueEmbed(player, 1, 10, client.config.embedColor, client.user?.id);
    await interaction.update({
      embeds: [result.embed],
      components: buildQueueComponents(guildId, result.page, result.totalPages, result.totalTracks),
    });
    return;
  }

  await replyError(interaction, "That button is no longer available.");
}

async function handleSearchComponent(
  interaction: ComponentInteraction,
  client: BotClient,
  customId: string,
): Promise<void> {
  if (!interaction.guild) {
    await replyError(interaction, "Search only works inside a server.");
    return;
  }

  if (customId.startsWith("cd:s:pick:")) {
    const sessionId = customId.slice("cd:s:pick:".length);
    const session = client.searchSessions.get(sessionId);
    if (!session) {
      await replyError(interaction, "This search expired. Run `/search` again.");
      return;
    }
    if (session.userId !== interaction.user.id) {
      await replyError(interaction, "Only the person who ran the search can pick a result.");
      return;
    }
    const selected = interaction.isStringSelectMenu() ? interaction.values : [];
    const indexes = selected
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value >= 0 && value < session.tracks.length);
    if (indexes.length === 0) {
      await replyError(interaction, "Pick a track from the list first.");
      return;
    }
    const chosen = indexes.map((index) => session.tracks[index] as Track);
    await interaction.deferUpdate();
    const context = await getOrCreatePlayer(client, interaction);
    await enqueueTracks(context.player, chosen);
    client.searchSessions.delete(sessionId);
    const embed = buildTrackAddedEmbed(chosen, undefined, client.config.embedColor);
    await interaction.editReply({ embeds: [embed], components: [] });
    await refreshPlayerPanel(client, context.player).catch(() => undefined);
    return;
  }

  const action = parseParts(customId, 4);
  if (!action) {
    await replyError(interaction, "That button is no longer available.");
    return;
  }
  const sessionId = customId.slice(`cd:s:${action[2] ?? ""}:`.length);
  const session = client.searchSessions.get(sessionId);
  if (!session) {
    await replyError(interaction, "This search expired. Run `/search` again.");
    return;
  }
  if (session.userId !== interaction.user.id) {
    await replyError(interaction, "Only the person who ran the search can use these buttons.");
    return;
  }

  const actionName = action[2] ?? "";
  if (actionName === "cancel") {
    client.searchSessions.delete(sessionId);
    await interaction.update({
      embeds: [baseEmbed().setTitle("Search cancelled").setDescription("Run `/search` to look again.")],
      components: [],
    });
    return;
  }

  await interaction.deferUpdate();
  const context = await getOrCreatePlayer(client, interaction);

  if (actionName === "top") {
    const track = session.tracks[0];
    if (!track) throw new Error("That search has no results left.");
    await enqueueTracks(context.player, [track]);
    client.searchSessions.delete(sessionId);
    await interaction.editReply({
      embeds: [buildTrackAddedEmbed([track], undefined, client.config.embedColor)],
      components: [],
    });
    await refreshPlayerPanel(client, context.player).catch(() => undefined);
    return;
  }

  if (actionName === "all") {
    if (session.tracks.length === 0) throw new Error("That search has no results left.");
    await enqueueTracks(context.player, session.tracks);
    client.searchSessions.delete(sessionId);
    await interaction.editReply({
      embeds: [buildTrackAddedEmbed(session.tracks, undefined, client.config.embedColor)],
      components: [],
    });
    await refreshPlayerPanel(client, context.player).catch(() => undefined);
    return;
  }

  await replyError(interaction, "That button is no longer available.");
}

async function handleLyricsComponent(
  interaction: ComponentInteraction,
  client: BotClient,
  customId: string,
): Promise<void> {
  const parts = parseParts(customId, 5);
  if (!parts || parts[2] !== "page") {
    await replyError(interaction, "That button is no longer available.");
    return;
  }
  const sessionId = parts[3] ?? "";
  const page = Number(parts[4] ?? "1") || 1;
  if (!sessionId) {
    await replyError(interaction, "That button is no longer available.");
    return;
  }
  const session = client.lyricsSessions.get(sessionId);
  if (!session) {
    await replyError(interaction, "These lyrics expired. Use `/lyrics` again.");
    return;
  }
  if (session.userId !== interaction.user.id) {
    await replyError(interaction, "Only the person who opened the lyrics can turn pages.");
    return;
  }
  const pages = lyricsPages(session.doc);
  const clamped = Math.min(Math.max(1, page), pages.length);
  await interaction.update({
    embeds: [buildLyricsPageEmbed(session.doc, { info: { title: session.doc.title, uri: "" } }, clamped - 1, pages)],
    components: buildLyricsComponents(sessionId, clamped, pages.length),
  });
}

async function handlePlaylistComponent(
  interaction: ComponentInteraction,
  client: BotClient,
  customId: string,
): Promise<void> {
  const parts = customId.split(":");
  const sessionId = parts[3] ?? "";
  if (parts[2] !== "pick" || !sessionId) {
    await replyError(interaction, "That picker is no longer available.");
    return;
  }
  const session = client.playlistSessions.get(sessionId);
  if (!session) {
    await replyError(interaction, "This playlist picker expired. Run `/play` with the link again.");
    return;
  }
  if (session.userId !== interaction.user.id) {
    await replyError(interaction, "Only the person who queued this playlist can pick tracks.");
    return;
  }
  const value = interaction.isStringSelectMenu() ? interaction.values[0] : undefined;
  const index = Number.parseInt(value ?? "", 10);
  if (!Number.isInteger(index) || index < 0 || index >= session.tracks.length) {
    await replyError(interaction, "That track is not on the picker anymore.");
    return;
  }
  const chosen = session.tracks[index] as Track;
  const player = requirePlayer(client, session.guildId);
  const upcoming = player.queue.tracks;
  const position = upcoming.findIndex(
    (track) => track.info.identifier === chosen.info.identifier && track.info.uri === chosen.info.uri,
  );
  if (position === -1) {
    await replyError(interaction, "That track already left the queue.");
    return;
  }
  const removed = await player.queue.splice(position, 1);
  const moved = (Array.isArray(removed) ? removed[0] : removed) as Track | undefined;
  if (!moved) {
    await replyError(interaction, "That track already left the queue.");
    return;
  }
  await player.queue.add(moved, 0);
  await interaction.reply({
    embeds: [successEmbed(`Moved ${trackLink(moved, 60)} to play next.`)],
    flags: MessageFlags.Ephemeral,
  });
}
