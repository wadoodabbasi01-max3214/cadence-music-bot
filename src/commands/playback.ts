import { ActionRowBuilder, ButtonBuilder, MessageFlags, SlashCommandBuilder, StringSelectMenuBuilder, type ChatInputCommandInteraction, type GuildMember, type VoiceBasedChannel } from "discord.js";
import type { Player } from "lavalink-client";
import type { BotClient } from "../bot/client.js";
import { respond } from "../bot/respond.js";
import { buildPlaylistComponents, buildSearchComponents, buildPlayerPanelComponents, buildSuggestionComponents } from "../bot/ui/components.js";
import {
  baseEmbed,
  buildNowPlayingEmbed,
  buildSuggestionsEmbed,
  buildTrackAddedEmbed,
  infoEmbed,
  successEmbed,
  trackDurationLabel,
  trackLink,
} from "../bot/ui/embeds.js";
import { clearEmptyLeave, clearPlayerPanel, refreshPlayerPanel, scheduleEmptyLeave } from "../bot/ui/panel.js";
import {
  ensureSameVoice,
  getOrCreatePlayer,
  hasDjPermission,
  requireGuild,
  requirePlayer,
} from "../music/controller.js";
import { enqueueTracks } from "../music/playback.js";
import { clearFollowedPlaylist, getFollowedPlaylist, setFollowedPlaylist } from "../music/follow.js";
import { buildSuggestions } from "../music/suggest.js";
import { resolveTracks } from "../music/resolver.js";
import { trackToSaved } from "../services/database.js";
import { clamp, formatDuration, parseDuration } from "../utils/duration.js";
import { UserError } from "../utils/errors.js";
import { cleanLabel, pluralize } from "../utils/format.js";
import { SEARCH_SOURCE_CHOICES, type SearchSource } from "../utils/source.js";
import type { Command } from "./types.js";

function currentTrack(player: Player) {
  const track = player.queue.current;
  if (!track) throw new UserError("Nothing is playing right now. Use `/play` to start some music.");
  return track;
}

function requireSeekable(player: Player) {
  const track = currentTrack(player);
  if (track.info.isStream) throw new UserError("Live streams can't be seeked.");
  if (track.info.isSeekable === false) throw new UserError("This track isn't seekable.");
  return track;
}

async function refreshQuietly(client: BotClient, player: Player): Promise<void> {
  await refreshPlayerPanel(client, player).catch(() => undefined);
}

export const playCommand: Command = {
  category: "Playback",
  cooldownMs: 2500,
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Play a song, playlist, album, or link from YouTube, Spotify, Apple Music, Deezer and more")
    .addStringOption((option) =>
      option.setName("query").setDescription("Song name, search query, or URL").setRequired(true).setMaxLength(1000),
    )
    .addBooleanOption((option) => option.setName("next").setDescription("Play next (insert at the front of the queue)"))
    .addBooleanOption((option) => option.setName("shuffle").setDescription("Shuffle playlists and albums before queuing"))
    .addStringOption((option) =>
      option
        .setName("source")
        .setDescription("Where to search for text queries (default: Auto)")
        .addChoices(...SEARCH_SOURCE_CHOICES),
    ),
  async execute(interaction, client) {
    const query = interaction.options.getString("query", true);
    const next = interaction.options.getBoolean("next") ?? false;
    const shuffle = interaction.options.getBoolean("shuffle") ?? false;
    const source = (interaction.options.getString("source") as SearchSource | null) ?? "auto";
    await interaction.deferReply();
    const context = await getOrCreatePlayer(client, interaction);
    const result = await resolveTracks(client.lavalink, client.config, query, interaction.user, { source });
    const { started } = await enqueueTracks(context.player, result.tracks, { next, shuffle });
    const embed = buildTrackAddedEmbed(result.tracks, result.playlist, client.config.embedColor);
    let followNote = "";
    if (result.playlist?.url && result.tracks.length > 1 && !/list=RD/i.test(result.playlist.url)) {
      setFollowedPlaylist(context.player, result.playlist, result.tracks);
      followNote = `Following "${cleanLabel(result.playlist.name, 40)}" — new songs added to it will be queued automatically`;
    }
    const footerBits = [result.note, followNote].filter(Boolean);
    if (footerBits.length > 0) embed.setFooter({ text: footerBits.join(" • ") });
    if (next && !started) embed.setTitle(`Playing next • ${pluralize(result.tracks.length, "track")}`);
    let components: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[] | undefined;
    if (result.playlist && result.tracks.length > 1) {
      const sessionId = client.playlistSessions.create({
        userId: interaction.user.id,
        guildId: interaction.guildId!,
        tracks: result.tracks,
        sourceUrl: result.playlist.url,
        createdAt: Date.now(),
      });
      components = buildPlaylistComponents(sessionId, result.tracks, result.playlist.url);
    }
    await respond(interaction, { embeds: [embed], components });
  },
};

export const searchCommand: Command = {
  category: "Playback",
  cooldownMs: 2500,
  data: new SlashCommandBuilder()
    .setName("search")
    .setDescription("Search for tracks and pick what to play from an interactive menu")
    .addStringOption((option) =>
      option.setName("query").setDescription("Song name, artist, or URL").setRequired(true).setMaxLength(1000),
    )
    .addStringOption((option) =>
      option
        .setName("source")
        .setDescription("Where to search (default: Auto)")
        .addChoices(...SEARCH_SOURCE_CHOICES),
    ),
  async execute(interaction, client) {
    const query = interaction.options.getString("query", true);
    const source = (interaction.options.getString("source") as SearchSource | null) ?? "auto";
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await resolveTracks(client.lavalink, client.config, query, interaction.user, {
      source,
      searchLimit: 10,
    });
    const tracks = result.tracks.slice(0, 25);
    if (tracks.length === 0) throw new UserError("No results found.");
    const sessionId = client.searchSessions.create({
      userId: interaction.user.id,
      guildId: interaction.guildId ?? "",
      query,
      tracks,
      createdAt: Date.now(),
    });
    const lines = tracks
      .slice(0, 10)
      .map(
        (track, index) =>
          `**${index + 1}.** ${trackLink(track, 55)} • ${cleanLabel(track.info.author, 30)} \`${trackDurationLabel(track)}\``,
      );
    const embed = baseEmbed(client.config.embedColor)
      .setTitle(`Search: ${cleanLabel(query, 80)}`)
      .setDescription(lines.join("\n"));
    if (result.note) embed.setFooter({ text: result.note });
    else if (!result.isSearch) embed.setFooter({ text: "Loaded from link" });
    await respond(interaction, { embeds: [embed], components: buildSearchComponents(sessionId, tracks) });
  },
};

export const pauseCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("pause").setDescription("Pause the current track"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    if (player.paused) throw new UserError("The player is already paused.");
    await player.pause();
    await refreshQuietly(client, player);
    await respond(interaction, { embeds: [successEmbed("Paused the player.")], ephemeral: true });
  },
};

export const resumeCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("resume").setDescription("Resume the paused track"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    if (!player.paused) throw new UserError("The player is already playing.");
    await player.resume();
    await refreshQuietly(client, player);
    await respond(interaction, { embeds: [successEmbed("Resumed playback.")], ephemeral: true });
  },
};

export const skipCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Skip the current track (DJs skip instantly; everyone else votes)")
    .addIntegerOption((option) =>
      option.setName("amount").setDescription("How many tracks to skip (DJ only)").setMinValue(1).setMaxValue(1000),
    ),
  async execute(interaction, client) {
    const guild = requireGuild(interaction);
    const player = requirePlayer(client, guild.id);
    const member = await ensureSameVoice(client, interaction, player);
    const track = currentTrack(player);
    const amount = interaction.options.getInteger("amount") ?? 1;
    const settings = client.db.getGuildSettings(guild.id);
    const isDj = hasDjPermission(member, settings);

    if (isDj) {
      const count = Math.min(amount, player.queue.tracks.length + 1);
      player.setData("skipVotes", []);
      await player.skip(count, false);
      await respond(interaction, {
        embeds: [
          successEmbed(
            count === 1
              ? `Skipped **${cleanLabel(track.info.title, 60)}**.`
              : `Skipped **${count}** tracks, starting with **${cleanLabel(track.info.title, 50)}**.`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (amount > 1) throw new UserError("Only DJs can skip multiple tracks.");
    if (!settings.voteSkip) throw new UserError("Vote skipping is disabled on this server. Ask a DJ to skip.");

    const channel = player.voiceChannelId ? guild.channels.cache.get(player.voiceChannelId) : null;
    const listeners =
      channel && "members" in channel
        ? (channel as VoiceBasedChannel).members.filter((channelMember: GuildMember) => !channelMember.user.bot).size
        : 1;
    const eligible = Math.max(1, listeners);
    const required = Math.max(1, Math.ceil(eligible * clamp(settings.voteSkipRatio, 0, 1)));
    const stored = player.getData("skipVotes");
    const votes = Array.isArray(stored) ? [...(stored as string[])] : [];
    if (votes.includes(interaction.user.id)) {
      throw new UserError(`You already voted to skip (**${votes.length}/${required}** votes).`);
    }
    votes.push(interaction.user.id);
    player.setData("skipVotes", votes);

    if (votes.length >= required) {
      player.setData("skipVotes", []);
      await player.skip(1, false);
      await respond(interaction, {
        embeds: [
          successEmbed(`Vote passed (**${votes.length}/${required}**) — skipping **${cleanLabel(track.info.title, 60)}**.`),
        ],
        ephemeral: true,
      });
      return;
    }

    await respond(interaction, {
      embeds: [
        infoEmbed(
          "Vote to skip",
          `**${votes.length}/${required}** votes to skip **${cleanLabel(track.info.title, 60)}**. ${required - votes.length} more needed.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const previousCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("previous").setDescription("Play the previous track again"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const previous = await player.queue.shiftPrevious();
    if (!previous) throw new UserError("There is no previous track in the history.");
    const current = player.queue.current;
    if (current) await player.queue.add(current, 0);
    await player.queue.add(previous, 0);
    if (current) await player.skip(1, false);
    else await player.play();
    await respond(interaction, {
      embeds: [successEmbed(`Going back to **${cleanLabel(previous.info.title, 60)}**.`)],
      ephemeral: true,
    });
  },
};

export const stopCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("stop").setDescription("Stop playback and clear the queue"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    clearFollowedPlaylist(player);
    await player.stopPlaying(true, false);
    await clearPlayerPanel(client, player, "Playback stopped", "Use `/play` to start the music again.");
    scheduleEmptyLeave(client, player);
    await respond(interaction, {
      embeds: [successEmbed("Stopped playback and cleared the queue.")],
      ephemeral: true,
    });
  },
};

export const disconnectCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("disconnect").setDescription("Disconnect from voice and clear the player"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    clearEmptyLeave(client, player.guildId);
    await clearPlayerPanel(client, player, "Disconnected", "I left the voice channel. Use `/play` to bring me back.");
    await player.destroy("Command", true);
    await respond(interaction, {
      embeds: [successEmbed("Disconnected and cleared the player.")],
      ephemeral: true,
    });
  },
};

export const nowPlayingCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("nowplaying").setDescription("Show the current track with interactive controls"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    if (!player.queue.current) throw new UserError("Nothing is playing right now. Use `/play` to start some music.");
    await respond(interaction, {
      embeds: [buildNowPlayingEmbed(player, client.config.embedColor, client.user?.id)],
      components: buildPlayerPanelComponents(player),
    });
  },
};

export const seekCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder()
    .setName("seek")
    .setDescription("Jump to a timestamp in the current track")
    .addStringOption((option) =>
      option.setName("time").setDescription("Timestamp like 1:30, 90, or 1m30s").setRequired(true).setMaxLength(32),
    ),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const track = requireSeekable(player);
    const raw = interaction.options.getString("time", true).trim();
    const relative = /^[+-]/.test(raw);
    const parsed = parseDuration(relative ? raw.slice(1) : raw);
    if (parsed === null) throw new UserError("Invalid timestamp. Try `1:30`, `90`, `1m30s`, `+30s`, or `-15s`.");
    const target = relative
      ? clamp((player.position ?? 0) + (raw.startsWith("-") ? -parsed : parsed), 0, track.info.duration)
      : clamp(parsed, 0, track.info.duration);
    await player.seek(target);
    await refreshQuietly(client, player);
    await respond(interaction, {
      embeds: [successEmbed(`Seeked to **${formatDuration(target)}** / ${formatDuration(track.info.duration)}.`)],
      ephemeral: true,
    });
  },
};

async function seekRelative(interaction: ChatInputCommandInteraction, client: BotClient, deltaSign: 1 | -1): Promise<void> {
  const player = requirePlayer(client, requireGuild(interaction).id);
  await ensureSameVoice(client, interaction, player, { requireDj: true });
  const track = requireSeekable(player);
  const raw = interaction.options.getString("time", true);
  const amount = parseDuration(raw);
  if (amount === null || amount <= 0) throw new UserError("Invalid duration. Try `10`, `30s`, `1m30s`, or `1:30`.");
  const target = clamp(Math.max(0, player.position ?? 0) + deltaSign * amount, 0, track.info.duration);
  await player.seek(target);
  await refreshQuietly(client, player);
  await respond(interaction, {
    embeds: [
      successEmbed(
        `${deltaSign > 0 ? "Skipped ahead" : "Rewound"} to **${formatDuration(target)}** / ${formatDuration(track.info.duration)}.`,
      ),
    ],
    ephemeral: true,
  });
}

function relativeSeekCommand(name: "forward" | "rewind", sign: 1 | -1): Command {
  return {
    category: "Playback",
    data: new SlashCommandBuilder()
      .setName(name)
      .setDescription(sign > 0 ? "Skip ahead in the current track" : "Rewind in the current track")
      .addStringOption((option) =>
        option
          .setName("time")
          .setDescription("How far, like 10, 30s, 1m30s, or 1:30")
          .setRequired(true)
          .setMaxLength(32),
      ),
    async execute(interaction, client) {
      await seekRelative(interaction, client, sign);
    },
  };
}

export const forwardCommand = relativeSeekCommand("forward", 1);
export const rewindCommand = relativeSeekCommand("rewind", -1);

export const replayCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("replay").setDescription("Restart the current track from the beginning"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const track = requireSeekable(player);
    await player.seek(0);
    await refreshQuietly(client, player);
    await respond(interaction, {
      embeds: [successEmbed(`Restarted **${cleanLabel(track.info.title, 60)}**.`)],
      ephemeral: true,
    });
  },
};

export const volumeCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder()
    .setName("volume")
    .setDescription("Set the player volume (0–1000%, 100% is normal)")
    .addIntegerOption((option) =>
      option.setName("level").setDescription("Volume percentage from 0 to 1000").setRequired(true).setMinValue(0).setMaxValue(1000),
    ),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const level = interaction.options.getInteger("level", true);
    await player.setVolume(level);
    await refreshQuietly(client, player);
    const warning = level > 200 ? "\nCareful: above 200% can distort audio and is loud enough to hurt your ears." : "";
    await respond(interaction, {
      embeds: [successEmbed(`Volume set to **${level}%**.${warning}`)],
      ephemeral: true,
    });
  },
};

export const grabCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder().setName("grab").setDescription("Save the current track to your favorites"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    const track = currentTrack(player);
    const { added } = client.db.addFavorite(interaction.user.id, trackToSaved(track));
    await respond(interaction, {
      embeds: [
        added
          ? successEmbed(`${trackLink(track, 70)} was saved to your favorites. View them with \`/favorite list\`.`)
          : infoEmbed("Already saved", `${trackLink(track, 70)} is already in your favorites.`),
      ],
      ephemeral: true,
    });
  },
};

export const ttsCommand: Command = {
  category: "Playback",
  data: new SlashCommandBuilder()
    .setName("tts")
    .setDescription("Speak a message in your voice channel using text-to-speech")
    .addStringOption((option) =>
      option.setName("text").setDescription("What should I say?").setRequired(true).setMaxLength(500),
    ),
  async execute(interaction, client) {
    const text = interaction.options.getString("text", true).trim();
    if (!text) throw new UserError("Give me something to say.");
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const context = await getOrCreatePlayer(client, interaction);
    const query = `ftts://${encodeURIComponent(text)}`;
    const result = await resolveTracks(client.lavalink, client.config, query, interaction.user);
    const embed = buildTrackAddedEmbed(result.tracks, undefined, client.config.embedColor);
    embed.setTitle("Text to speech queued");
    await enqueueTracks(context.player, result.tracks);
    await respond(interaction, { embeds: [embed] });
  },
};

export const followCommand: Command = {
  category: "Queue",
  cooldownMs: 2500,
  data: new SlashCommandBuilder()
    .setName("follow")
    .setDescription("Follow a playlist — new songs added to it are queued automatically")
    .addStringOption((option) =>
      option.setName("url").setDescription("Playlist or album link (YouTube, Spotify, Apple Music, Deezer…)").setMaxLength(1000),
    )
    .addBooleanOption((option) => option.setName("stop").setDescription("Stop following the current playlist")),
  async execute(interaction, client) {
    const stop = interaction.options.getBoolean("stop") ?? false;
    const url = interaction.options.getString("url")?.trim();
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });

    if (stop) {
      const current = getFollowedPlaylist(player);
      clearFollowedPlaylist(player);
      await refreshQuietly(client, player);
      await respond(interaction, {
        embeds: [
          current
            ? successEmbed(`Stopped following **${cleanLabel(current.name, 50)}**. Songs already queued stay in the queue.`)
            : infoEmbed("Not following anything", "No playlist is being followed right now."),
        ],
        ephemeral: true,
      });
      return;
    }

    if (!url) {
      const current = getFollowedPlaylist(player);
      if (!current) {
        throw new UserError("No playlist is being followed. Use `/follow url:<playlist link>` to start following one.");
      }
      const picked = current.addedCount > 0 ? `\n${pluralize(current.addedCount, "new track")} picked up automatically so far.` : "";
      await respond(interaction, {
        embeds: [
          successEmbed(
            `Following **${cleanLabel(current.name, 60)}**${current.author ? ` by ${cleanLabel(current.author, 40)}` : ""}.${picked}\nNew songs added to it will be queued here automatically. Stop with \`/follow stop\`.`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    await interaction.deferReply();
    const result = await resolveTracks(client.lavalink, client.config, url, interaction.user);
    if (!result.playlist?.url || result.tracks.length < 2) {
      throw new UserError("That link isn't a playlist I can follow. Give me a playlist or album URL.");
    }
    setFollowedPlaylist(player, result.playlist, result.tracks);
    await enqueueTracks(player, result.tracks);
    await refreshQuietly(client, player);
    const embed = successEmbed(
      `Now following **${cleanLabel(result.playlist.name, 50)}** — ${pluralize(result.tracks.length, "track")} added to the queue.\nWhenever new songs are added to that playlist, I'll queue them here automatically. Stop with \`/follow stop\`.`,
    );
    await respond(interaction, { embeds: [embed] });
  },
};

export const suggestCommand: Command = {
  category: "Queue",
  cooldownMs: 2500,
  data: new SlashCommandBuilder()
    .setName("suggest")
    .setDescription("Suggest songs to play next based on what's playing now"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player);
    await interaction.deferReply();
    const track = player.queue.current;
    if (!track) throw new UserError("Play something first — I suggest songs based on the current track.");
    const tracks = await buildSuggestions(client.lavalink, player, interaction.user);
    if (tracks.length === 0) throw new UserError("Couldn't find any suggestions right now. Try again in a moment.");
    const sessionId = client.searchSessions.create({
      userId: interaction.user.id,
      guildId: interaction.guildId!,
      query: `Suggestions for ${track.info.title}`,
      tracks,
      createdAt: Date.now(),
    });
    await respond(interaction, {
      embeds: [buildSuggestionsEmbed(track, tracks, client.config.embedColor)],
      components: buildSuggestionComponents(sessionId, tracks, interaction.guildId!),
    });
  },
};
