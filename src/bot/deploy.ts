import type { BotClient } from "./client.js";
import { commands } from "../commands/index.js";
import { logger } from "../logger.js";
import { errorMessage } from "../utils/errors.js";

const log = logger.child("deploy");

export function commandPayload() {
  return commands.map((command) => command.data.toJSON());
}

export async function syncApplicationCommands(client: BotClient): Promise<void> {
  const application = client.application;
  if (!application) {
    log.warn("No Discord application available — skipping slash command registration.");
    return;
  }
  const payload = commandPayload();
  const devGuildId = client.config.discord.devGuildId;
  if (devGuildId) {
    try {
      const guild = await client.guilds.fetch(devGuildId);
      await guild.commands.set(payload);
      log.info(`Registered ${payload.length} slash commands in dev guild ${devGuildId}`);
    } catch (error) {
      log.warn(`Dev guild registration failed (${errorMessage(error)}); falling back to global commands`);
      await application.commands.set(payload);
      log.info(`Registered ${payload.length} global slash commands`);
    }
    return;
  }
  await application.commands.set(payload);
  log.info(`Registered ${payload.length} global slash commands`);
}
