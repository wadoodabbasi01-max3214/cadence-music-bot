import { Events, MessageFlags, type ChatInputCommandInteraction, type Interaction } from "discord.js";
import type { BotClient } from "./client.js";
import { handleComponentInteraction } from "./components-handler.js";
import { respond } from "./respond.js";
import { errorEmbed } from "./ui/embeds.js";
import { errorMessage, isUserError } from "../utils/errors.js";
import { logger } from "../logger.js";

const log = logger.child("interactions");

async function handleChatCommand(interaction: ChatInputCommandInteraction, client: BotClient): Promise<void> {
  const command = client.commands.get(interaction.commandName);
  if (!command) {
    log.warn(`Received unknown command /${interaction.commandName}`);
    return;
  }

  if (command.cooldownMs && command.cooldownMs > 0) {
    const key = `${interaction.user.id}:${command.data.name}`;
    const now = Date.now();
    const expiresAt = client.cooldowns.get(key) ?? 0;
    if (expiresAt > now) {
      const seconds = Math.ceil((expiresAt - now) / 1000);
      await respond(interaction, {
        embeds: [errorEmbed(`Slow down a little — try again in ${seconds}s.`, "Cooldown")],
        ephemeral: true,
      });
      return;
    }
    client.cooldowns.set(key, now + command.cooldownMs);
  }

  // Discord drops an interaction that is not acknowledged within 3 seconds.
  // If a command (or a slow Lavalink call) has not deferred by then, defer for it so the user never sees "The application did not respond".
  const ackTimer = setTimeout(() => {
    if (interaction.deferred || interaction.replied) return;
    log.warn(`/${command.data.name} was slow to acknowledge — deferring automatically`);
    void interaction.deferReply().catch(() => undefined);
  }, 2000);

  try {
    await command.execute(interaction, client);
    clearTimeout(ackTimer);
  } catch (error) {
    clearTimeout(ackTimer);
    if (!isUserError(error)) log.error(`/${command.data.name} failed: ${errorMessage(error)}`);
    const message = isUserError(error)
      ? error.message
      : "Something went wrong while running that command. Please try again.";
    const embed = errorEmbed(message);
    try {
      if (interaction.deferred && !interaction.replied) {
        await interaction.editReply({ embeds: [embed], components: [] });
      } else if (interaction.replied) {
        await interaction.followUp({ embeds: [embed], flags: MessageFlags.Ephemeral });
      } else {
        await respond(interaction, { embeds: [embed], ephemeral: true });
      }
    } catch (replyError) {
      log.warn(`Could not send error for /${command.data.name}: ${errorMessage(replyError)}`);
    }
  }
}

export async function handleInteraction(interaction: Interaction, client: BotClient): Promise<void> {
  try {
    if (interaction.isChatInputCommand()) {
      await handleChatCommand(interaction, client);
      return;
    }
    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);
      if (command?.autocomplete) {
        try {
          await command.autocomplete(interaction, client);
        } catch (error) {
          log.warn(`Autocomplete for /${interaction.commandName} failed: ${errorMessage(error)}`);
          if (!interaction.responded) await interaction.respond([]).catch(() => undefined);
        }
      } else if (!interaction.responded) {
        await interaction.respond([]).catch(() => undefined);
      }
      return;
    }
    if (interaction.isButton() || interaction.isAnySelectMenu()) {
      await handleComponentInteraction(interaction, client);
      return;
    }
  } catch (error) {
    log.error(`Unhandled interaction error: ${errorMessage(error)}`);
  }
}

export function registerInteractionEvents(client: BotClient): void {
  client.on(Events.InteractionCreate, (interaction) => {
    void handleInteraction(interaction, client);
  });
}
