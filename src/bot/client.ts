import { Client, Collection, GatewayIntentBits } from "discord.js";
import type { LavalinkManager } from "lavalink-client";
import type { Command } from "../commands/types.js";
import type { AppConfig } from "../config.js";
import { createLavalinkManager } from "../music/manager.js";
import type { Database } from "../services/database.js";
import { SessionStore } from "../utils/session-store.js";
import type { LyricsSession, PlaylistSession, SearchSession } from "./sessions.js";

export class BotClient extends Client {
  readonly commands = new Collection<string, Command>();
  readonly cooldowns = new Collection<string, number>();
  readonly searchSessions = new SessionStore<SearchSession>(10 * 60_000);
  readonly lyricsSessions = new SessionStore<LyricsSession>(15 * 60_000);
  readonly playlistSessions = new SessionStore<PlaylistSession>(15 * 60_000);
  readonly emptyLeaveTimers = new Map<string, NodeJS.Timeout>();
  readonly lavalink: LavalinkManager;

  constructor(
    readonly config: AppConfig,
    readonly db: Database,
  ) {
    super({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      allowedMentions: { parse: [], repliedUser: false },
    });
    this.lavalink = createLavalinkManager(this);
  }
}
