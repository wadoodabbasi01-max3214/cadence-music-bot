import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from "discord.js";
import type { BotClient } from "../bot/client.js";

export type CommandCategory = "Playback" | "Queue" | "Sound & Lyrics" | "Library" | "Server" | "Utility";

export type CommandData = SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;

export interface Command {
  data: CommandData;
  category: CommandCategory;
  cooldownMs?: number;
  execute(interaction: ChatInputCommandInteraction, client: BotClient): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction, client: BotClient): Promise<void>;
}
