import { LavalinkManager } from "lavalink-client";
import type { BotClient } from "../bot/client.js";
import { createAutoPlayFunction } from "./autoplay.js";

export function createLavalinkManager(client: BotClient): LavalinkManager {
  const requester = { id: client.user?.id ?? "autoplay", username: "Autoplay" };
  let autoPlay: ReturnType<typeof createAutoPlayFunction> | null = null;
  const manager: LavalinkManager = new LavalinkManager({
    nodes: [
      {
        id: client.config.lavalink.nodeId,
        host: client.config.lavalink.host,
        port: client.config.lavalink.port,
        authorization: client.config.lavalink.password,
        secure: client.config.lavalink.secure,
        retryAmount: client.config.lavalink.retryAmount,
        retryDelay: client.config.lavalink.retryDelayMs,
        // yt-dlp lookups (especially YouTube mixes and long searches) can take
        // longer than the client's 10s default; don't abort mid-load.
        requestSignalTimeoutMS: 60_000,
      },
    ],
    sendToShard: (guildId, payload) => {
      const guild = client.guilds.cache.get(guildId);
      if (guild?.shard) {
        guild.shard.send(payload);
        return;
      }
      client.ws.shards.first()?.send(payload);
    },
    autoSkip: true,
    autoSkipOnResolveError: true,
    autoMove: false,
    linksAllowed: true,
    catchLifeCycleRejections: true,
    queueOptions: {
      maxPreviousTracks: 100,
    },
    playerOptions: {
      defaultSearchPlatform: client.config.defaultSearchPlatform,
      volumeDecrementer: 1,
      applyVolumeAsFilter: false,
      onEmptyQueue: {
        autoPlayFunction: async (player, track) => {
          autoPlay ??= createAutoPlayFunction(manager, requester, client.config);
          await autoPlay(player, track);
        },
      },
      onDisconnect: {
        autoReconnect: true,
        autoReconnectOnlyWithTracks: false,
      },
    },
  });
  return manager;
}
