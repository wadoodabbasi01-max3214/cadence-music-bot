import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { BotClient } from "../bot/client.js";
import { respond } from "../bot/respond.js";
import { buildLyricsComponents } from "../bot/ui/components.js";
import { baseEmbed, infoEmbed, successEmbed } from "../bot/ui/embeds.js";
import { buildLyricsPageEmbed, lyricsPages } from "../bot/ui/lyrics.js";
import { refreshPlayerPanel } from "../bot/ui/panel.js";
import { ensureSameVoice, requireGuild, requirePlayer } from "../music/controller.js";
import { applyFilterPreset, FILTER_CHOICES, FILTER_PRESETS, type FilterPreset } from "../music/filters.js";
import {
  findActiveLineIndex,
  getLyricsForTrack,
  type LyricsDocument,
  type SyncedLine,
} from "../music/lyrics.js";
import { UserError } from "../utils/errors.js";
import { cleanLabel, safeHttpUrl } from "../utils/format.js";
import type { Command } from "./types.js";

export const filterCommand: Command = {
  category: "Sound & Lyrics",
  data: new SlashCommandBuilder()
    .setName("filter")
    .setDescription("Apply an audio filter or equalizer preset to the player")
    .addStringOption((option) =>
      option
        .setName("preset")
        .setDescription("Filter preset (choose Off to clear all filters)")
        .setRequired(true)
        .addChoices(...FILTER_CHOICES),
    ),
  async execute(interaction, client) {
    const player = requirePlayer(client, requireGuild(interaction).id);
    await ensureSameVoice(client, interaction, player, { requireDj: true });
    if (!player.queue.current) throw new UserError("Play something before applying a filter.");
    const value = interaction.options.getString("preset", true);
    if (!(FILTER_PRESETS as readonly string[]).includes(value)) throw new UserError("Unknown filter preset.");
    const preset = value as FilterPreset;
    const label = await applyFilterPreset(player, preset);
    await refreshPlayerPanel(client, player).catch(() => undefined);
    await respond(interaction, {
      embeds: [
        preset === "off"
          ? successEmbed("All audio filters were cleared.", "Filter: Off")
          : successEmbed(`Filter applied: **${label}**.`, "Filter updated"),
      ],
      ephemeral: true,
    });
  },
};

function liveLine(lines: SyncedLine[], index: number): string {
  const line = lines[index];
  return line ? line.text : "";
}

function buildLiveEmbed(doc: LyricsDocument, track: { info: { title: string; uri: string } }, index: number, color: number) {
  const lines = doc.synced;
  const previous = liveLine(lines, index - 1);
  const current = liveLine(lines, index);
  const next = liveLine(lines, index + 1);
  const body = [previous ? `-# ${previous}` : "", current ? `**${current}**` : "…", next ? `-# ${next}` : ""]
    .filter(Boolean)
    .join("\n\n");
  const embed = baseEmbed(color)
    .setTitle(`Live lyrics • ${cleanLabel(doc.title || track.info.title, 75)}`)
    .setDescription(body || "…");
  const url = safeHttpUrl(track.info.uri);
  if (url) embed.setURL(url);
  embed.setFooter({ text: `${doc.provider} • synced lyrics • updates every 4 seconds` });
  return embed;
}

async function startLiveLyrics(
  client: BotClient,
  interaction: Parameters<Command["execute"]>[0],
  guildId: string,
  track: { info: { title: string; uri: string; duration: number; isStream?: boolean } },
  doc: LyricsDocument,
  color: number,
): Promise<void> {
  const initialPlayer = client.lavalink.getPlayer(guildId);
  let index = findActiveLineIndex(doc.synced, initialPlayer?.position ?? 0);
  await interaction.editReply({ embeds: [buildLiveEmbed(doc, track, index, color)] });

  const trackUri = track.info.uri;
  const intervalMs = 4000;
  const maxRuntimeMs = track.info.isStream
    ? 20 * 60_000
    : Math.min(Math.max((track.info.duration || 60_000) + 15_000, 30_000), 30 * 60_000);
  let elapsed = 0;

  const timer = setInterval(() => {
    elapsed += intervalMs;
    const fresh = client.lavalink.getPlayer(guildId);
    const current = fresh?.queue.current;
    if (!fresh || !current || current.info.uri !== trackUri || elapsed > maxRuntimeMs) {
      clearInterval(timer);
      return;
    }
    const nextIndex = findActiveLineIndex(doc.synced, fresh.position ?? 0);
    if (nextIndex !== index) {
      index = nextIndex;
      void interaction.editReply({ embeds: [buildLiveEmbed(doc, track, index, color)] }).catch(() => {
        clearInterval(timer);
      });
    }
  }, intervalMs);
  timer.unref?.();
}

export const lyricsCommand: Command = {
  category: "Sound & Lyrics",
  data: new SlashCommandBuilder()
    .setName("lyrics")
    .setDescription("Show lyrics for the current track, with an optional live synced view")
    .addBooleanOption((option) =>
      option.setName("live").setDescription("Live-updating synced lyrics (ephemeral, updates every 4s)"),
    ),
  async execute(interaction, client) {
    const guild = requireGuild(interaction);
    const player = requirePlayer(client, guild.id);
    const track = player.queue.current;
    if (!track) throw new UserError("Nothing is playing right now. Use `/play` to start some music.");
    const live = interaction.options.getBoolean("live") ?? false;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const doc = await getLyricsForTrack(player, track, client.config);
    if (!doc) {
      throw new UserError(
        `No lyrics found for **${cleanLabel(track.info.title, 60)}** by **${cleanLabel(track.info.author, 40)}**.`,
      );
    }
    if (doc.instrumental) {
      await respond(interaction, {
        embeds: [infoEmbed(cleanLabel(track.info.title, 80), "This track is instrumental — no lyrics to show.")],
      });
      return;
    }

    if (live && doc.synced.length > 0) {
      await startLiveLyrics(client, interaction, guild.id, track, doc, client.config.embedColor);
      return;
    }

    const pages = lyricsPages(doc);
    const sessionId = client.lyricsSessions.create({
      userId: interaction.user.id,
      guildId: guild.id,
      doc,
      createdAt: Date.now(),
    });
    const embed = buildLyricsPageEmbed(doc, track, 0, pages, client.config.embedColor);
    if (live && doc.synced.length === 0) {
      embed.setFooter({ text: `Synced lyrics aren't available for this track • ${embed.data.footer?.text ?? doc.provider}` });
    }
    const components = pages.length > 1 ? buildLyricsComponents(sessionId, 1, pages.length) : [];
    await respond(interaction, { embeds: [embed], components });
  },
};
