import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";
import type { Track } from "lavalink-client";
import type { BotClient } from "../bot/client.js";
import { respond } from "../bot/respond.js";
import { buildQueueComponents } from "../bot/ui/components.js";
import { buildQueueEmbed, buildTrackAddedEmbed, infoEmbed, successEmbed, trackLink } from "../bot/ui/embeds.js";
import { clearEmptyLeave, refreshPlayerPanel, scheduleEmptyLeave } from "../bot/ui/panel.js";
import {
  ensureSameVoice,
  getOrCreatePlayer,
  requireGuild,
  requirePlayer,
} from "../music/controller.js";
import { enqueueTracks } from "../music/playback.js";
import { resolveTracks } from "../music/resolver.js";
import { UserError } from "../utils/errors.js";
import { cleanLabel, pluralize } from "../utils/format.js";
import type { Command } from "./types.js";

const RADIO_STATIONS = [
  { name: "Radio Paradise • main mix (eclectic rock)", value: "radioparadise_main", url: "https://stream.radioparadise.com/aac-128" },
  { name: "Radio Paradise • mellow mix", value: "radioparadise_mellow", url: "https://stream.radioparadise.com/mellow-128" },
  { name: "Radio Paradise • rock mix", value: "radioparadise_rock", url: "https://stream.radioparadise.com/rock-128" },
  { name: "Radio Paradise • global mix", value: "radioparadise_global", url: "https://stream.radioparadise.com/global-128" },
  { name: "Radio Paradise • eclectic mix", value: "radioparadise_eclectic", url: "https://stream.radioparadise.com/eclectic-128" },
  { name: "Groove Salad • ambient & downtempo", value: "groove_salad", url: "https://ice1.somafm.com/groovesalad-128-mp3" },
  { name: "Drone Zone • atmospheric ambient", value: "drone_zone", url: "https://ice1.somafm.com/dronezone-128-mp3" },
  { name: "Lush • mellow electronic", value: "lush", url: "https://ice1.somafm.com/lush-128-mp3" },
  { name: "Deep Space One • deep ambient & space", value: "deep_space_one", url: "https://ice1.somafm.com/deepspaceone-128-mp3" },
  { name: "Space Station Soma • mid-tempo electronics", value: "spacestation", url: "https://ice1.somafm.com/spacestation-128-mp3" },
  { name: "Indie Pop Rocks • indie pop", value: "indie_pop", url: "https://ice1.somafm.com/indiepop-128-mp3" },
  { name: "Underground 80s • synthpop & new wave", value: "underground_80s", url: "https://ice1.somafm.com/u80s-128-mp3" },
  { name: "Left Coast 70s • mellow album rock", value: "left_coast_70s", url: "https://ice1.somafm.com/seventies-128-mp3" },
  { name: "Metal Detector • heavy metal", value: "metal_detector", url: "https://ice1.somafm.com/metal-128-mp3" },
  { name: "DEF CON Radio • electronic & hacking culture", value: "defcon", url: "https://ice1.somafm.com/defcon-128-mp3" },
  { name: "Beat Blender • late-night deep house", value: "beat_blender", url: "https://ice1.somafm.com/beatblender-128-mp3" },
  { name: "Secret Agent • spy jazz & lounge", value: "secret_agent", url: "https://ice1.somafm.com/secretagent-128-mp3" },
  { name: "Illinois Street Lounge • vintage lounge", value: "illinois_lounge", url: "https://ice1.somafm.com/illstreet-128-mp3" },
  { name: "Folk Forward • indie folk & Americana", value: "folk_forward", url: "https://ice1.somafm.com/folkfwd-128-mp3" },
  { name: "Sonic Universe • avant jazz", value: "sonic_universe", url: "https://ice1.somafm.com/sonicuniverse-128-mp3" },
] as const;

function upcomingTracks(player: ReturnType<typeof requirePlayer>): Track[] {
  return player.queue.tracks as Track[];
}

async function refreshQuietly(client: BotClient, player: ReturnType<typeof requirePlayer>): Promise<void> {
  await refreshPlayerPanel(client, player).catch(() => undefined);
}

export const queueCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("queue")
    .setDescription("Show the music queue")
    .addIntegerOption((option) => option.setName("page").setDescription("Page number").setMinValue(1)),
  async execute(interaction, client) {
    const guild = requireGuild(interaction);
    const player = requirePlayer(client, guild.id);
    const page = interaction.options.getInteger("page") ?? 1;
    const result = buildQueueEmbed(player, page, 10, client.config.embedColor, client.user?.id);
    await respond(interaction, {
      embeds: [result.embed],
      components: buildQueueComponents(guild.id, result.page, result.totalPages, result.totalTracks),
      ephemeral: true,
    });
  },
};

export const loopCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("loop")
    .setDescription("Set repeat mode: off, the current track, or the whole queue")
    .addStringOption((option) =>
      option
        .setName("mode")
        .setDescription("Repeat mode")
        .setRequired(true)
        .addChoices(
          { name: "Off", value: "off" },
          { name: "Current track", value: "track" },
          { name: "Whole queue", value: "queue" },
        ),
    ),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const mode = interaction.options.getString("mode", true) as "off" | "track" | "queue";
    player.setRepeatMode(mode);
    await refreshQuietly(client, player);
    const text = mode === "track" ? "Repeating the current track." : mode === "queue" ? "Repeating the whole queue." : "Repeat mode is off.";
    await respond(interaction, { embeds: [successEmbed(text, "Loop updated")], ephemeral: true });
  },
};

export const shuffleCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder().setName("shuffle").setDescription("Shuffle the upcoming queue"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    if (player.queue.tracks.length < 2) throw new UserError("There need to be at least 2 upcoming tracks to shuffle.");
    const count = await player.queue.shuffle();
    await refreshQuietly(client, player);
    await respond(interaction, {
      embeds: [successEmbed(`Shuffled **${pluralize(count, "upcoming track")}**.`)],
      ephemeral: true,
    });
  },
};

export const autoplayCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("autoplay")
    .setDescription("Keep the music going with similar tracks when the queue ends (toggles if no option is given)")
    .addBooleanOption((option) => option.setName("enabled").setDescription("Turn autoplay on or off")),
  async execute(interaction, client) {
    const guild = requireGuild(interaction);
    const requested = interaction.options.getBoolean("enabled");
    const player = client.lavalink.getPlayer(guild.id);

    if (player) {
      await ensureSameVoice(client, interaction, player, { requireDj: true });
      const next = requested ?? !player.getData("autoplay");
      player.setData("autoplay", next);
      client.db.updateGuildSettings(guild.id, { autoplay: next });
      await refreshQuietly(client, player);
      await respond(interaction, {
        embeds: [
          successEmbed(
            next
              ? "Autoplay is **on**. When the queue ends I'll keep playing similar tracks."
              : "Autoplay is **off**. I'll stop when the queue ends.",
            "Autoplay updated",
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const settings = client.db.getGuildSettings(guild.id);
    const next = requested ?? !settings.autoplay;
    client.db.updateGuildSettings(guild.id, { autoplay: next });
    await respond(interaction, {
      embeds: [
        infoEmbed(
          "Autoplay updated",
          `Autoplay is now **${next ? "on" : "off"}** by default for this server. It applies the next time a player starts.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const removeCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("remove")
    .setDescription("Remove a track from the queue by its position")
    .addIntegerOption((option) =>
      option.setName("position").setDescription("Queue position (see /queue)").setRequired(true).setMinValue(1),
    ),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const upcoming = upcomingTracks(player);
    const position = interaction.options.getInteger("position", true);
    if (position > upcoming.length) {
      throw new UserError(`There are only **${pluralize(upcoming.length, "upcoming track")}** in the queue.`);
    }
    const removed = await player.queue.remove(position - 1);
    const track = removed?.removed?.[0] as Track | undefined;
    await refreshQuietly(client, player);
    await respond(interaction, {
      embeds: [
        successEmbed(
          track
            ? `Removed **${cleanLabel(track.info.title, 60)}** from position ${position}.`
            : `Removed position ${position} from the queue.`,
        ),
      ],
      ephemeral: true,
    });
  },
};

export const moveCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("move")
    .setDescription("Move a track to another position in the queue")
    .addIntegerOption((option) =>
      option.setName("from").setDescription("Current position").setRequired(true).setMinValue(1),
    )
    .addIntegerOption((option) =>
      option.setName("to").setDescription("New position").setRequired(true).setMinValue(1),
    ),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const upcoming = upcomingTracks(player);
    const from = interaction.options.getInteger("from", true);
    const to = interaction.options.getInteger("to", true);
    if (from === to) throw new UserError("The source and destination positions are the same.");
    if (from > upcoming.length || to > upcoming.length) {
      throw new UserError(`There are only **${pluralize(upcoming.length, "upcoming track")}** in the queue.`);
    }
    const removed = await player.queue.splice(from - 1, 1);
    const track = (Array.isArray(removed) ? removed[0] : removed) as Track | undefined;
    if (!track) throw new UserError(`Couldn't find a track at position ${from}.`);
    await player.queue.add(track, to - 1);
    await refreshQuietly(client, player);
    await respond(interaction, {
      embeds: [
        successEmbed(`Moved **${cleanLabel(track.info.title, 55)}** from position ${from} to ${to}.`),
      ],
      ephemeral: true,
    });
  },
};

export const jumpCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("jump")
    .setDescription("Jump straight to a track in the queue, skipping everything before it")
    .addIntegerOption((option) =>
      option.setName("position").setDescription("Queue position (see /queue)").setRequired(true).setMinValue(1),
    ),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const upcoming = upcomingTracks(player);
    const position = interaction.options.getInteger("position", true);
    if (position > upcoming.length) {
      throw new UserError(`There are only **${pluralize(upcoming.length, "upcoming track")}** in the queue.`);
    }
    const target = upcoming[position - 1] as Track;
    if (position > 1) await player.queue.splice(0, position - 1);
    if (player.queue.current) await player.skip(1, false);
    else await player.play();
    await respond(interaction, {
      embeds: [successEmbed(`Jumping to **${trackLink(target, 60)}**.`)],
      ephemeral: true,
    });
  },
};

export const clearCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder().setName("clear").setDescription("Clear all upcoming tracks (keeps the current song playing)"),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    const upcoming = upcomingTracks(player);
    if (upcoming.length === 0) throw new UserError("The queue is already empty.");
    await player.queue.splice(0, upcoming.length);
    await refreshQuietly(client, player);
    await respond(interaction, {
      embeds: [successEmbed(`Cleared **${pluralize(upcoming.length, "upcoming track")}**.`)],
      ephemeral: true,
    });
  },
};

export const stayCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("stay")
    .setDescription("24/7 mode: stay in the voice channel even when the queue is empty (toggles if no option is given)")
    .addBooleanOption((option) => option.setName("enabled").setDescription("Turn 24/7 mode on or off")),
  async execute(interaction, client) {
    const guild = requireGuild(interaction);
    const settings = client.db.getGuildSettings(guild.id);
    const next = interaction.options.getBoolean("enabled") ?? !settings.stay247;
    client.db.updateGuildSettings(guild.id, { stay247: next });
    const player = client.lavalink.getPlayer(guild.id);
    if (next) {
      clearEmptyLeave(client, guild.id);
    } else if (player && !player.queue.current && player.queue.tracks.length === 0) {
      scheduleEmptyLeave(client, player);
    }
    await respond(interaction, {
      embeds: [
        successEmbed(
          next
            ? "24/7 mode is **on**. I'll stay in the voice channel even when nothing is queued."
            : "24/7 mode is **off**. I'll leave after the queue has been empty for a while.",
          "24/7 mode updated",
        ),
      ],
      ephemeral: true,
    });
  },
};

export const radioCommand: Command = {
  category: "Queue",
  data: new SlashCommandBuilder()
    .setName("radio")
    .setDescription("Play a live radio station (Radio Paradise, SomaFM)")
    .addStringOption((option) =>
      option
        .setName("station")
        .setDescription("Which station?")
        .setRequired(true)
        .addChoices(...RADIO_STATIONS.map((station) => ({ name: station.name, value: station.value }))),
    ),
  async execute(interaction: ChatInputCommandInteraction, client) {
    const stationValue = interaction.options.getString("station", true);
    const station = RADIO_STATIONS.find((item) => item.value === stationValue);
    if (!station) throw new UserError("Unknown radio station.");
    await interaction.deferReply();
    const context = await getOrCreatePlayer(client, interaction);
    const result = await resolveTracks(client.lavalink, client.config, station.url, interaction.user);
    await enqueueTracks(context.player, result.tracks);
    const embed = buildTrackAddedEmbed(result.tracks, undefined, client.config.embedColor).setTitle(
      `Radio • ${station.name}`,
    );
    embed.setDescription(`Live stream queued from **${station.name}**. Use \`/stop\` to end the radio.`);
    await respond(interaction, { embeds: [embed] });
  },
};
