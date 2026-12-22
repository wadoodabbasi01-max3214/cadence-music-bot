import {
  PermissionFlagsBits,
  type Collection,
  type Guild,
  type GuildMember,
  type Message,
  type NewsChannel,
  type TextChannel,
  type ThreadChannel,
  type User,
  type VoiceBasedChannel,
  type VoiceChannel,
} from "discord.js";
import type { Player, Track } from "lavalink-client";
import type { BotClient } from "../bot/client.js";
import type { GuildSettings, SavedTrack } from "../services/database.js";
import { logger } from "../logger.js";
import { mapWithConcurrency } from "../utils/async.js";
import { errorMessage, UserError } from "../utils/errors.js";
import { isUrl } from "../utils/source.js";
import { applyFilterPreset } from "./filters.js";
import { resolveTracks } from "./resolver.js";

const log = logger.child("controller");

export type SendableChannel = TextChannel | NewsChannel | ThreadChannel | VoiceChannel;

export interface GuildInteractionLike {
  guild: Guild | null;
  user: User;
  channelId: string | null;
}

export interface PlayerContext {
  player: Player;
  guild: Guild;
  member: GuildMember;
  voiceChannel: VoiceBasedChannel;
  textChannel: SendableChannel | null;
}

export function canSend(channel: unknown): channel is SendableChannel {
  return (
    typeof channel === "object" &&
    channel !== null &&
    "send" in channel &&
    typeof (channel as { send?: unknown }).send === "function" &&
    "messages" in channel
  );
}

export async function resolveSendableChannel(
  client: BotClient,
  channelId: string | null | undefined,
): Promise<SendableChannel | null> {
  if (!channelId) return null;
  const cached = client.channels.cache.get(channelId);
  const channel = cached ?? (await client.channels.fetch(channelId).catch(() => null));
  return canSend(channel) ? channel : null;
}

export function requireGuild(interaction: GuildInteractionLike): Guild {
  if (!interaction.guild) throw new UserError("This command only works inside a server.");
  return interaction.guild;
}

export function hasDjPermission(member: GuildMember, settings: Pick<GuildSettings, "djRoleId">): boolean {
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  if (member.permissions.has(PermissionFlagsBits.ManageGuild)) return true;
  if (!settings.djRoleId) return true;
  return member.roles.cache.has(settings.djRoleId);
}

export function requirePlayer(client: BotClient, guildId: string): Player {
  const player = client.lavalink.getPlayer(guildId);
  if (!player) {
    throw new UserError("Nothing is playing right now. Use `/play` to start some music.");
  }
  return player;
}

export async function requireVoice(interaction: GuildInteractionLike): Promise<{
  guild: Guild;
  member: GuildMember;
  voiceChannel: VoiceBasedChannel;
}> {
  const guild = requireGuild(interaction);
  const member = await guild.members.fetch(interaction.user.id);
  const voiceChannel = member.voice.channel;
  if (!voiceChannel) throw new UserError("Join a voice channel first.");
  if (voiceChannel.joinable === false) {
    throw new UserError(`I don't have permission to join <#${voiceChannel.id}>.`);
  }
  if ("speakable" in voiceChannel && voiceChannel.speakable === false) {
    throw new UserError(`I don't have permission to speak in <#${voiceChannel.id}>.`);
  }
  return { guild, member, voiceChannel };
}

export async function ensureSameVoice(
  client: BotClient,
  interaction: GuildInteractionLike,
  player: Player,
  options: { requireDj?: boolean } = {},
): Promise<GuildMember> {
  const guild = requireGuild(interaction);
  const member = await guild.members.fetch(interaction.user.id);
  if (!player.voiceChannelId || member.voice.channelId !== player.voiceChannelId) {
    const target = player.voiceChannelId ? `<#${player.voiceChannelId}>` : "the bot's voice channel";
    throw new UserError(`Join ${target} to control the player.`);
  }
  if (options.requireDj) {
    const settings = client.db.getGuildSettings(guild.id);
    if (!hasDjPermission(member, settings)) {
      throw new UserError(
        settings.djRoleId
          ? `You need the <@&${settings.djRoleId}> DJ role (or Manage Server) to do that.`
          : "You need DJ permissions to do that.",
      );
    }
  }
  return member;
}

export async function getOrCreatePlayer(client: BotClient, interaction: GuildInteractionLike): Promise<PlayerContext> {
  const { guild, member, voiceChannel } = await requireVoice(interaction);
  const settings = client.db.getGuildSettings(guild.id);
  const textChannel = await resolveSendableChannel(client, interaction.channelId);
  let player = client.lavalink.getPlayer(guild.id);

  if (player) {
    if (player.voiceChannelId !== voiceChannel.id) {
      const currentChannel = player.voiceChannelId ? guild.channels.cache.get(player.voiceChannelId) : null;
      const members =
        currentChannel && "members" in currentChannel
          ? (currentChannel.members as Collection<string, GuildMember>)
          : null;
      const humanListeners = members ? members.filter((channelMember) => !channelMember.user.bot).size : 0;
      if (humanListeners > 0 && !hasDjPermission(member, settings)) {
        throw new UserError(
          `I'm already playing in <#${player.voiceChannelId}>. Join that channel or ask a DJ to move me.`,
        );
      }
      if (player.voiceChannelId) {
        await player.changeVoiceState({ voiceChannelId: voiceChannel.id });
      } else {
        await player.connect();
      }
      player.setData("panel", undefined);
    } else {
      await player.connect();
    }
    if (textChannel) player.textChannelId = textChannel.id;
    return { player, guild, member, voiceChannel, textChannel };
  }

  player = client.lavalink.createPlayer({
    guildId: guild.id,
    voiceChannelId: voiceChannel.id,
    textChannelId: textChannel?.id,
    volume: settings.defaultVolume,
    selfDeaf: true,
    selfMute: false,
    applyVolumeAsFilter: false,
  });
  player.setData("autoplay", settings.autoplay);
  player.setData("filter", "off");
  player.setData("recentTrackUris", []);
  player.setData("skipVotes", []);
  player.setData("panel", undefined);
  await player.connect();
  try {
    await applyFilterPreset(player, "off");
  } catch (error) {
    log.debug(`Could not apply the default warm EQ: ${errorMessage(error)}`);
  }

  return { player, guild, member, voiceChannel, textChannel };
}

export async function sendToPlayerChannel(
  client: BotClient,
  player: Player,
  payload: { embeds?: unknown[]; content?: string },
): Promise<Message | null> {
  const channel = await resolveSendableChannel(client, player.textChannelId);
  if (!channel) return null;
  try {
    return await channel.send(payload as never);
  } catch {
    return null;
  }
}

function savedTrackQuery(track: SavedTrack): string {
  const source = track.sourceName.toLowerCase();
  if (isUrl(track.uri) && !["spotify", "applemusic", "deezer"].includes(source)) {
    return track.uri;
  }
  return `ytsearch:${track.title} ${track.author}`;
}

export async function resolveSavedTracks(
  client: BotClient,
  saved: readonly SavedTrack[],
  requester: unknown,
  concurrency = 4,
): Promise<{ tracks: Track[]; failed: SavedTrack[] }> {
  const failed: SavedTrack[] = [];
  const resolved = await mapWithConcurrency(saved, concurrency, async (savedTrack) => {
    try {
      const result = await resolveTracks(client.lavalink, client.config, savedTrackQuery(savedTrack), requester, {
        searchLimit: 1,
      });
      const track = result.tracks[0];
      if (!track) {
        failed.push(savedTrack);
        return null;
      }
      return track;
    } catch {
      failed.push(savedTrack);
      return null;
    }
  });
  return {
    tracks: resolved.filter((track): track is Track => Boolean(track)),
    failed,
  };
}

export async function resolveUserPlaylist(
  client: BotClient,
  userId: string,
  query: string,
  requester: unknown,
): Promise<{ tracks: Track[]; failed: SavedTrack[]; playlistName: string }> {
  const playlist = client.db.findPlaylist(userId, query);
  if (!playlist) throw new UserError(`You don't have a playlist called **${query.slice(0, 60)}**.`);
  if (playlist.tracks.length === 0) throw new UserError(`Playlist **${playlist.name}** is empty. Add songs with \`/playlist add\`.`);
  const { tracks, failed } = await resolveSavedTracks(client, playlist.tracks, requester);
  return { tracks, failed, playlistName: playlist.name };
}
