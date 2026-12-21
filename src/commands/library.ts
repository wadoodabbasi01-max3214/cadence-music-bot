import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { BotClient } from "../bot/client.js";
import { respond } from "../bot/respond.js";
import { baseEmbed, infoEmbed, successEmbed } from "../bot/ui/embeds.js";
import { getOrCreatePlayer, requireGuild, requirePlayer, resolveSavedTracks, resolveUserPlaylist } from "../music/controller.js";
import { enqueueTracks } from "../music/playback.js";
import { resolveTracks } from "../music/resolver.js";
import { trackToSaved, type SavedTrack, type UserPlaylist } from "../services/database.js";
import { formatDuration, formatLongDuration } from "../utils/duration.js";
import { UserError } from "../utils/errors.js";
import { cleanLabel, pluralize, safeHttpUrl, truncate } from "../utils/format.js";
import type { Command } from "./types.js";

const PAGE_SIZE = 10;

function savedDuration(track: SavedTrack): string {
  return track.isStream || !track.duration ? "LIVE" : formatDuration(track.duration);
}

function savedLink(track: SavedTrack, maxLength = 55): string {
  const url = safeHttpUrl(track.uri);
  const label = cleanLabel(track.title, maxLength);
  return url ? `[${label}](${url})` : label;
}

function savedLine(track: SavedTrack, index: number): string {
  return `**${index}.** ${savedLink(track, 50)} • ${cleanLabel(track.author, 30)} \`${savedDuration(track)}\``;
}

function totalSavedDuration(tracks: readonly SavedTrack[]): number {
  return tracks.reduce((total, track) => total + (track.isStream ? 0 : track.duration), 0);
}

function playlistLine(playlist: UserPlaylist, index: number): string {
  return `**${index}.** ${cleanLabel(playlist.name, 50)} • ${pluralize(playlist.tracks.length, "track")} • ${formatLongDuration(totalSavedDuration(playlist.tracks))}${playlist.description ? `\n-# ${truncate(cleanLabel(playlist.description, 80), 80)}` : ""}`;
}

export const favoriteCommand: Command = {
  category: "Library",
  data: new SlashCommandBuilder()
    .setName("favorite")
    .setDescription("Save songs to your personal favorites and play them anywhere")
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Save a song (or the current track) to your favorites")
        .addStringOption((option) =>
          option.setName("query").setDescription("Song name or link (omit to save what's playing now)").setMaxLength(1000),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a song from your favorites")
        .addStringOption((option) =>
          option
            .setName("query")
            .setDescription("Title, artist, URL, or the number from /favorite list")
            .setRequired(true)
            .setMaxLength(300),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("List your favorite tracks")
        .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("play")
        .setDescription("Queue all of your favorites")
        .addBooleanOption((option) => option.setName("shuffle").setDescription("Shuffle before queuing")),
    ),
  async execute(interaction, client) {
    const guild = requireGuild(interaction);
    const sub = interaction.options.getSubcommand(true);

    if (sub === "add") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const query = interaction.options.getString("query");
      let saved: SavedTrack[] = [];
      if (query) {
        const result = await resolveTracks(client.lavalink, client.config, query, interaction.user, { searchLimit: 1 });
        saved = result.tracks.map(trackToSaved);
      } else {
        const player = requirePlayer(client, guild.id);
        const track = player.queue.current;
        if (!track) throw new UserError("Nothing is playing right now. Give me a song to save with `/favorite add query:`.");
        saved = [trackToSaved(track)];
      }
      let added = 0;
      let existing = 0;
      for (const track of saved) {
        if (client.db.addFavorite(interaction.user.id, track).added) added += 1;
        else existing += 1;
      }
      const embed =
        added > 0
          ? successEmbed(
              `Saved **${pluralize(added, "track")}** to your favorites.${existing > 0 ? ` ${existing} already saved.` : ""}\nView them with \`/favorite list\` or play them with \`/favorite play\`.`,
              "Favorites updated",
            )
          : infoEmbed("Already saved", `All ${pluralize(existing, "track")} were already in your favorites.`);
      await respond(interaction, { embeds: [embed] });
      return;
    }

    if (sub === "remove") {
      const query = interaction.options.getString("query", true).trim();
      const favorites = client.db.getFavorites(interaction.user.id);
      if (favorites.length === 0) throw new UserError("Your favorites list is empty.");
      let index = -1;
      if (/^\d+$/.test(query)) {
        const numeric = Number(query) - 1;
        if (numeric >= 0 && numeric < favorites.length) index = numeric;
      }
      if (index === -1) {
        const needle = query.toLowerCase();
        index = favorites.findIndex(
          (entry) =>
            entry.uri.toLowerCase() === needle ||
            `${entry.title} ${entry.author}`.toLowerCase().includes(needle),
        );
      }
      if (index === -1) throw new UserError(`Couldn't find **${cleanLabel(query, 60)}** in your favorites.`);
      const removed = favorites[index] as SavedTrack;
      client.db.removeFavorite(interaction.user.id, (entry) => entry.uri === removed.uri);
      await respond(interaction, {
        embeds: [successEmbed(`Removed **${cleanLabel(removed.title, 60)}** from your favorites.`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "list") {
      const favorites = client.db.getFavorites(interaction.user.id);
      if (favorites.length === 0) {
        await respond(interaction, {
          embeds: [infoEmbed("Favorites", "You have no favorites yet. Add one with `/favorite add` or `/grab` while a song plays.")],
          ephemeral: true,
        });
        return;
      }
      const totalPages = Math.max(1, Math.ceil(favorites.length / PAGE_SIZE));
      const page = Math.min(totalPages, Math.max(1, interaction.options.getInteger("page") ?? 1));
      const start = (page - 1) * PAGE_SIZE;
      const lines = favorites.slice(start, start + PAGE_SIZE).map((entry, offset) => savedLine(entry, start + offset + 1));
      const embed = baseEmbed(client.config.embedColor)
        .setTitle("Your Favorites")
        .setDescription(lines.join("\n"))
        .setFooter({
          text: `Page ${page} of ${totalPages} • ${pluralize(favorites.length, "track")} • ${formatLongDuration(totalSavedDuration(favorites))}`,
        });
      await respond(interaction, { embeds: [embed], ephemeral: true });
      return;
    }

    if (sub === "play") {
      await interaction.deferReply();
      const favorites = client.db.getFavorites(interaction.user.id);
      if (favorites.length === 0) throw new UserError("Your favorites list is empty. Add songs with `/favorite add`.");
      const shuffle = interaction.options.getBoolean("shuffle") ?? false;
      const context = await getOrCreatePlayer(client, interaction);
      const { tracks, failed } = await resolveSavedTracks(client, favorites, interaction.user);
      if (tracks.length === 0) throw new UserError("None of your favorites could be resolved right now. Please try again in a moment.");
      await enqueueTracks(context.player, tracks, { shuffle });
      const embed = successEmbed(
        `Queued **${pluralize(tracks.length, "favorite")}**${shuffle ? " (shuffled)" : ""}.${failed.length > 0 ? ` ${failed.length} couldn't be resolved.` : ""}`,
        "Favorites queued",
      );
      await respond(interaction, { embeds: [embed] });
    }
  },
};

async function playlistAutocomplete(interaction: Parameters<NonNullable<Command["autocomplete"]>>[0], client: BotClient): Promise<void> {
  const focused = interaction.options.getFocused(true);
  if (focused.name !== "name") {
    await interaction.respond([]);
    return;
  }
  const needle = String(focused.value ?? "").toLowerCase();
  const choices = client.db
    .getPlaylists(interaction.user.id)
    .filter((playlist) => playlist.name.toLowerCase().includes(needle))
    .slice(0, 25)
    .map((playlist) => ({
      name: `${playlist.name} • ${pluralize(playlist.tracks.length, "track")}`.slice(0, 100),
      value: playlist.name.slice(0, 100),
    }));
  await interaction.respond(choices);
}

export const playlistCommand: Command = {
  category: "Library",
  data: new SlashCommandBuilder()
    .setName("playlist")
    .setDescription("Create unlimited personal playlists and play them anywhere")
    .addSubcommand((sub) =>
      sub
        .setName("create")
        .setDescription("Create a new playlist")
        .addStringOption((option) => option.setName("name").setDescription("Playlist name").setRequired(true).setMaxLength(60))
        .addStringOption((option) =>
          option.setName("description").setDescription("Optional description").setMaxLength(200),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("delete")
        .setDescription("Delete one of your playlists")
        .addStringOption((option) =>
          option.setName("name").setDescription("Playlist name").setRequired(true).setAutocomplete(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("list")
        .setDescription("List your playlists")
        .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("show")
        .setDescription("Show the tracks in a playlist")
        .addStringOption((option) =>
          option.setName("name").setDescription("Playlist name").setRequired(true).setAutocomplete(true),
        )
        .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("play")
        .setDescription("Queue a playlist")
        .addStringOption((option) =>
          option.setName("name").setDescription("Playlist name").setRequired(true).setAutocomplete(true),
        )
        .addBooleanOption((option) => option.setName("shuffle").setDescription("Shuffle before queuing")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("add")
        .setDescription("Add songs to a playlist — the current track, a search result, or a whole playlist/album link")
        .addStringOption((option) =>
          option.setName("name").setDescription("Playlist name").setRequired(true).setAutocomplete(true),
        )
        .addStringOption((option) =>
          option
            .setName("query")
            .setDescription("Song name or URL (omit to add the current track)")
            .setMaxLength(1000),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("remove")
        .setDescription("Remove a track from a playlist by its position")
        .addStringOption((option) =>
          option.setName("name").setDescription("Playlist name").setRequired(true).setAutocomplete(true),
        )
        .addIntegerOption((option) =>
          option.setName("position").setDescription("Track position (see /playlist show)").setRequired(true).setMinValue(1),
        ),
    ),
  autocomplete: playlistAutocomplete,
  async execute(interaction, client) {
    const guild = requireGuild(interaction);
    const sub = interaction.options.getSubcommand(true);
    const userId = interaction.user.id;

    const findOrThrow = (name: string): UserPlaylist => {
      const playlist = client.db.findPlaylist(userId, name);
      if (!playlist) throw new UserError(`You don't have a playlist called **${cleanLabel(name, 60)}**.`);
      return playlist;
    };

    if (sub === "create") {
      const name = interaction.options.getString("name", true).trim();
      const description = interaction.options.getString("description") ?? "";
      const playlist = client.db.createPlaylist(userId, name, description);
      if (!playlist) throw new UserError(`You already have a playlist called **${cleanLabel(name, 60)}**.`);
      await respond(interaction, {
        embeds: [
          successEmbed(
            `Created playlist **${cleanLabel(playlist.name, 60)}**.\nAdd songs with \`/playlist add name:${cleanLabel(playlist.name, 40)}\`.`,
            "Playlist created",
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (sub === "delete") {
      const name = interaction.options.getString("name", true);
      const removed = client.db.deletePlaylist(userId, name);
      if (!removed) throw new UserError(`You don't have a playlist called **${cleanLabel(name, 60)}**.`);
      await respond(interaction, {
        embeds: [successEmbed(`Deleted playlist **${cleanLabel(removed.name, 60)}** (${pluralize(removed.tracks.length, "track")}).`)],
        ephemeral: true,
      });
      return;
    }

    if (sub === "list") {
      const playlists = client.db.getPlaylists(userId);
      if (playlists.length === 0) {
        await respond(interaction, {
          embeds: [infoEmbed("Your Playlists", "You have no playlists yet. Create one with `/playlist create`.")],
          ephemeral: true,
        });
        return;
      }
      const totalPages = Math.max(1, Math.ceil(playlists.length / PAGE_SIZE));
      const page = Math.min(totalPages, Math.max(1, interaction.options.getInteger("page") ?? 1));
      const start = (page - 1) * PAGE_SIZE;
      const lines = playlists.slice(start, start + PAGE_SIZE).map((playlist, offset) => playlistLine(playlist, start + offset + 1));
      const embed = baseEmbed(client.config.embedColor)
        .setTitle("Your Playlists")
        .setDescription(lines.join("\n"))
        .setFooter({ text: `Page ${page} of ${totalPages} • ${pluralize(playlists.length, "playlist")}` });
      await respond(interaction, { embeds: [embed], ephemeral: true });
      return;
    }

    if (sub === "show") {
      const playlist = findOrThrow(interaction.options.getString("name", true));
      if (playlist.tracks.length === 0) {
        await respond(interaction, {
          embeds: [infoEmbed(playlist.name, "This playlist is empty. Add songs with `/playlist add`.")],
          ephemeral: true,
        });
        return;
      }
      const totalPages = Math.max(1, Math.ceil(playlist.tracks.length / PAGE_SIZE));
      const page = Math.min(totalPages, Math.max(1, interaction.options.getInteger("page") ?? 1));
      const start = (page - 1) * PAGE_SIZE;
      const lines = playlist.tracks.slice(start, start + PAGE_SIZE).map((track, offset) => savedLine(track, start + offset + 1));
      const embed = baseEmbed(client.config.embedColor)
        .setTitle(`Playlist • ${cleanLabel(playlist.name, 70)}`)
        .setDescription(lines.join("\n"))
        .setFooter({
          text: `Page ${page} of ${totalPages} • ${pluralize(playlist.tracks.length, "track")} • ${formatLongDuration(totalSavedDuration(playlist.tracks))}`,
        });
      if (playlist.description) embed.setAuthor({ name: truncate(cleanLabel(playlist.description, 100), 100) });
      await respond(interaction, { embeds: [embed], ephemeral: true });
      return;
    }

    if (sub === "play") {
      const name = interaction.options.getString("name", true);
      const shuffle = interaction.options.getBoolean("shuffle") ?? false;
      await interaction.deferReply();
      const context = await getOrCreatePlayer(client, interaction);
      const { tracks, failed, playlistName } = await resolveUserPlaylist(client, userId, name, interaction.user);
      await enqueueTracks(context.player, tracks, { shuffle });
      const embed = successEmbed(
        `Queued **${pluralize(tracks.length, "track")}** from **${cleanLabel(playlistName, 60)}**${shuffle ? " (shuffled)" : ""}.${failed.length > 0 ? ` ${failed.length} couldn't be resolved.` : ""}`,
        "Playlist queued",
      );
      await respond(interaction, { embeds: [embed] });
      return;
    }

    if (sub === "add") {
      const playlist = findOrThrow(interaction.options.getString("name", true));
      const query = interaction.options.getString("query");
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      let saved: SavedTrack[];
      if (query) {
        const result = await resolveTracks(client.lavalink, client.config, query, interaction.user, { searchLimit: 1 });
        saved = result.tracks.map(trackToSaved);
      } else {
        const player = requirePlayer(client, guild.id);
        const track = player.queue.current;
        if (!track) throw new UserError("Nothing is playing. Give me a song or link with the `query` option.");
        saved = [trackToSaved(track)];
      }
      const { added, skipped, playlist: updated } = client.db.addTracksToPlaylist(userId, playlist.id, saved);
      if (added === 0) {
        await respond(interaction, {
          embeds: [infoEmbed("Already in playlist", `All ${pluralize(skipped, "track")} are already in **${cleanLabel(playlist.name, 60)}**.`)],
        });
        return;
      }
      await respond(interaction, {
        embeds: [
          successEmbed(
            `Added **${pluralize(added, "track")}** to **${cleanLabel(updated?.name ?? playlist.name, 60)}**.${skipped > 0 ? ` ${skipped} already existed.` : ""}\nThe playlist now has **${pluralize(updated?.tracks.length ?? playlist.tracks.length, "track")}**.`,
          ),
        ],
      });
      return;
    }

    if (sub === "remove") {
      const playlist = findOrThrow(interaction.options.getString("name", true));
      const position = interaction.options.getInteger("position", true);
      if (position > playlist.tracks.length) {
        throw new UserError(`**${cleanLabel(playlist.name, 60)}** only has ${pluralize(playlist.tracks.length, "track")}.`);
      }
      const { removed } = client.db.removeTrackFromPlaylist(userId, playlist.id, (_track, index) => index === position - 1);
      if (!removed) throw new UserError(`Couldn't find a track at position ${position}.`);
      await respond(interaction, {
        embeds: [
          successEmbed(
            `Removed **${cleanLabel(removed.title, 60)}** from **${cleanLabel(playlist.name, 60)}**. The playlist now has ${pluralize(playlist.tracks.length, "track")}.`,
          ),
        ],
        ephemeral: true,
      });
    }
  },
};

export const historyCommand: Command = {
  category: "Library",
  data: new SlashCommandBuilder()
    .setName("history")
    .setDescription("Review the tracks you've played")
    .addSubcommand((sub) =>
      sub
        .setName("show")
        .setDescription("Show your recently played tracks")
        .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
    )
    .addSubcommand((sub) => sub.setName("clear").setDescription("Clear your listening history")),
  async execute(interaction, client) {
    const sub = interaction.options.getSubcommand(true);
    if (sub === "clear") {
      client.db.clearHistory(interaction.user.id);
      await respond(interaction, {
        embeds: [successEmbed("Your listening history was cleared.")],
        ephemeral: true,
      });
      return;
    }
    const history = client.db.getHistory(interaction.user.id);
    if (history.length === 0) {
      await respond(interaction, {
        embeds: [infoEmbed("Listening History", "Nothing here yet. Tracks you play will show up automatically.")],
        ephemeral: true,
      });
      return;
    }
    const totalPages = Math.max(1, Math.ceil(history.length / PAGE_SIZE));
    const page = Math.min(totalPages, Math.max(1, interaction.options.getInteger("page") ?? 1));
    const start = (page - 1) * PAGE_SIZE;
    const lines = history.slice(start, start + PAGE_SIZE).map((entry, offset) => {
      const timestamp = Math.floor(entry.playedAt / 1000);
      return `**${start + offset + 1}.** ${savedLink(entry, 50)} • ${cleanLabel(entry.author, 25)} \`${savedDuration(entry)}\` • <t:${timestamp}:R>`;
    });
    const embed = baseEmbed(client.config.embedColor)
      .setTitle("Your Listening History")
      .setDescription(lines.join("\n"))
      .setFooter({ text: `Page ${page} of ${totalPages} • ${pluralize(history.length, "play")}` });
    await respond(interaction, { embeds: [embed], ephemeral: true });
  },
};
