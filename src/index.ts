import dotenv from "dotenv";

dotenv.config({ override: true });
import { loadConfig, type AppConfig } from "./config.js";
import { logger, setLogLevel } from "./logger.js";
import { Database } from "./services/database.js";
import { BotClient } from "./bot/client.js";
import { registerEvents } from "./bot/events.js";
import { registerInteractionEvents } from "./bot/interactions.js";
import { startPanelUpdater } from "./bot/ui/panel.js";
import { startPlaylistFollower } from "./music/follow.js";
import { ensureYtdlpDaemon } from "./music/prefetch.js";
import { commands } from "./commands/index.js";
import { errorMessage } from "./utils/errors.js";

async function main(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`Configuration error: ${errorMessage(error)}`);
    console.error("Copy .env.example to .env and fill in DISCORD_TOKEN (and any optional keys).");
    process.exitCode = 1;
    return;
  }
  setLogLevel(config.logLevel);
  const log = logger.child("main");

  const db = new Database(config.dataDir);
  const client = new BotClient(config, db);
  for (const command of commands) client.commands.set(command.data.name, command);
  log.info(`Loaded ${client.commands.size} commands`);

  registerEvents(client);
  registerInteractionEvents(client);
  ensureYtdlpDaemon();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Received ${signal} — shutting down`);
    try {
      for (const player of [...client.lavalink.players.values()]) {
        await player.destroy("Shutdown", true).catch(() => undefined);
      }
      client.removeAllListeners();
      await client.destroy();
    } catch (error) {
      log.warn(`Shutdown cleanup issue: ${errorMessage(error)}`);
    }
    db.flushSync();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("exit", () => db.flushSync());
  process.on("unhandledRejection", (reason) => {
    log.error(`Unhandled rejection: ${errorMessage(reason)}`);
  });
  process.on("uncaughtException", (error) => {
    log.error(`Uncaught exception: ${errorMessage(error)}`);
  });

  try {
    await client.login(config.discord.token);
  } catch (error) {
    log.error(`Discord login failed: ${errorMessage(error)}`);
    db.flushSync();
    process.exitCode = 1;
    return;
  }

  startPanelUpdater(client);
  startPlaylistFollower(client);
  log.info("Sada-e-Dil is online.");
}

main().catch((error: unknown) => {
  console.error(`Fatal startup error: ${errorMessage(error)}`);
  process.exitCode = 1;
});
