import type { Player } from "lavalink-client";
import type { BotClient } from "../client.js";
import { logger } from "../../logger.js";
import { resolveSendableChannel } from "../../music/controller.js";
import { buildNowPlayingEmbed, baseEmbed } from "./embeds.js";
import { buildPlayerPanelComponents } from "./components.js";

export interface PanelRef {
  channelId: string;
  messageId: string;
}

const log = logger.child("panel");

export function getPanelRef(player: Player): PanelRef | undefined {
  const value = player.getData("panel") as PanelRef | undefined;
  if (value && typeof value.channelId === "string" && typeof value.messageId === "string") return value;
  return undefined;
}

export async function refreshPlayerPanel(client: BotClient, player: Player): Promise<void> {
  if (!player.queue.current) return;
  const settings = client.db.getGuildSettings(player.guildId);
  const ref = getPanelRef(player);
  if (!ref && !settings.announceTracks) return;

  const embed = buildNowPlayingEmbed(player, client.config.embedColor, client.user?.id);
  const components = buildPlayerPanelComponents(player);

  if (ref) {
    const channel = await resolveSendableChannel(client, ref.channelId);
    if (channel) {
      try {
        const message = await channel.messages.fetch(ref.messageId);
        await message.edit({ embeds: [embed], components });
        return;
      } catch {
        player.setData("panel", undefined);
      }
    } else {
      player.setData("panel", undefined);
    }
  }

  const channel = await resolveSendableChannel(client, player.textChannelId);
  if (!channel) return;
  try {
    const message = await channel.send({ embeds: [embed], components });
    player.setData("panel", { channelId: channel.id, messageId: message.id } satisfies PanelRef);
  } catch (error) {
    log.warn(`Could not send now-playing panel in guild ${player.guildId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function clearPlayerPanel(
  client: BotClient,
  player: Player,
  title: string,
  description: string,
): Promise<void> {
  const ref = getPanelRef(player);
  player.setData("panel", undefined);
  if (!ref) return;
  const channel = await resolveSendableChannel(client, ref.channelId);
  if (!channel) return;
  try {
    const message = await channel.messages.fetch(ref.messageId);
    const embed = baseEmbed(client.config.embedColor).setTitle(title).setDescription(description);
    await message.edit({ embeds: [embed], components: [] });
  } catch {
    // The panel message may have been deleted or the channel may have changed.
  }
}

export function clearEmptyLeave(client: BotClient, guildId: string): void {
  const timer = client.emptyLeaveTimers.get(guildId);
  if (timer) {
    clearTimeout(timer);
    client.emptyLeaveTimers.delete(guildId);
  }
}

export function scheduleEmptyLeave(client: BotClient, player: Player): void {
  const guildId = player.guildId;
  clearEmptyLeave(client, guildId);
  const settings = client.db.getGuildSettings(guildId);
  if (settings.stay247) return;

  const leave = async (): Promise<void> => {
    client.emptyLeaveTimers.delete(guildId);
    const current = client.lavalink.getPlayer(guildId);
    if (!current) return;
    if (current.queue.current || current.queue.tracks.length > 0) return;
    if (client.db.getGuildSettings(guildId).stay247) return;
    await clearPlayerPanel(client, current, "Queue ended", "I left the voice channel because the queue stayed empty. Use `/play` to bring me back.");
    await current.destroy("QueueEmpty").catch((error: unknown) => {
      log.warn(`Failed to destroy empty player ${guildId}: ${error instanceof Error ? error.message : String(error)}`);
    });
  };

  if (client.config.leaveTimeoutMs <= 0) {
    void leave();
    return;
  }
  const timer = setTimeout(() => void leave(), client.config.leaveTimeoutMs);
  timer.unref?.();
  client.emptyLeaveTimers.set(guildId, timer);
}

export function startPanelUpdater(client: BotClient): NodeJS.Timeout | undefined {
  const interval = client.config.panelUpdateIntervalMs;
  if (interval <= 0) return undefined;
  const timer = setInterval(() => {
    for (const player of client.lavalink.players.values()) {
      if (!player.queue.current) continue;
      void refreshPlayerPanel(client, player).catch(() => undefined);
    }
  }, interval);
  timer.unref?.();
  return timer;
}
