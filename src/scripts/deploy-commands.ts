import "dotenv/config";
import { REST, Routes } from "discord.js";
import { loadConfig } from "../config.js";
import { commandPayload } from "../bot/deploy.js";
import { errorMessage } from "../utils/errors.js";

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.discord.token) {
    throw new Error("discord token is not set. Add it to your .env file first.");
  }

  const rest = new REST({ version: "10" }).setToken(config.discord.token);
  const applicationId =
    config.discord.clientId ?? ((await rest.get(Routes.user()) as { id: string }).id);
  const payload = commandPayload();

  if (config.discord.devGuildId) {
    const route = Routes.applicationGuildCommands(applicationId, config.discord.devGuildId);
    await rest.put(route, { body: payload });
    console.log(`Registered ${payload.length} slash commands in dev guild ${config.discord.devGuildId}.`);
  } else {
    await rest.put(Routes.applicationCommands(applicationId), { body: payload });
    console.log(`Registered ${payload.length} global slash commands (may take up to an hour to appear everywhere).`);
  }
}

main().catch((error: unknown) => {
  console.error(`Command deployment failed: ${errorMessage(error)}`);
  process.exitCode = 1;
});
