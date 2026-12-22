import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type APIApplicationCommandOption } from "discord.js";
import type { BotClient } from "../bot/client.js";
import { respond } from "../bot/respond.js";
import { baseEmbed, buildHelpEmbed, infoEmbed, successEmbed } from "../bot/ui/embeds.js";
import { formatLongDuration } from "../utils/duration.js";
import { UserError } from "../utils/errors.js";
import { formatNumber, pluralize } from "../utils/format.js";
import type { Command } from "./types.js";

function requireManager(interaction: Parameters<Command["execute"]>[0]): void {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    throw new UserError("You need the **Manage Server** permission to change settings.");
  }
}

export const settingsCommand: Command = {
  category: "Server",
  data: new SlashCommandBuilder()
    .setName("settings")
    .setDescription("View or change this server's music settings")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub.setName("view").setDescription("Show the current server settings"))
    .addSubcommand((sub) =>
      sub
        .setName("dj-role")
        .setDescription("Set or clear the DJ role (leave role empty to let everyone control playback)")
        .addRoleOption((option) => option.setName("role").setDescription("The role that acts as DJ")),
    )
    .addSubcommand((sub) =>
      sub
        .setName("default-volume")
        .setDescription("Set the default volume for new players")
        .addIntegerOption((option) =>
          option.setName("percent").setDescription("Volume from 0 to 100").setRequired(true).setMinValue(0).setMaxValue(100),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("announce")
        .setDescription("Turn 'now playing' announcements on or off")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Announce tracks").setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("vote-skip")
        .setDescription("Configure vote skipping for non-DJs")
        .addBooleanOption((option) => option.setName("enabled").setDescription("Allow vote skipping").setRequired(true))
        .addNumberOption((option) =>
          option
            .setName("ratio")
            .setDescription("Share of listeners needed to skip (0.05 to 1, default 0.5)")
            .setMinValue(0.05)
            .setMaxValue(1),
        ),
    )
    .addSubcommand((sub) => sub.setName("reset").setDescription("Reset every server setting to its default")),
  async execute(interaction, client) {
    requireManager(interaction);
    const guild = interaction.guild;
    if (!guild) throw new UserError("This command only works inside a server.");
    const subcommand = interaction.options.getSubcommand(true);

    if (subcommand === "view") {
      const settings = client.db.getGuildSettings(guild.id);
      const embed = baseEmbed(client.config.embedColor)
        .setTitle("Server settings")
        .addFields(
          {
            name: "DJ role",
            value: settings.djRoleId ? `<@&${settings.djRoleId}>` : "Everyone can control playback",
            inline: true,
          },
          { name: "Default volume", value: `${settings.defaultVolume}%`, inline: true },
          { name: "Autoplay", value: settings.autoplay ? "On" : "Off", inline: true },
          { name: "Announce tracks", value: settings.announceTracks ? "On" : "Off", inline: true },
          { name: "24/7 mode", value: settings.stay247 ? "On" : "Off", inline: true },
          {
            name: "Vote skip",
            value: settings.voteSkip ? `On (${Math.round(settings.voteSkipRatio * 100)}% of listeners)` : "Off",
            inline: true,
          },
        )
        .setFooter({ text: "Change these with /settings and pick an option" });
      await respond(interaction, { embeds: [embed], ephemeral: true });
      return;
    }

    if (subcommand === "dj-role") {
      const role = interaction.options.getRole("role");
      client.db.updateGuildSettings(guild.id, { djRoleId: role?.id ?? null });
      await respond(interaction, {
        embeds: [
          successEmbed(
            role
              ? `Members with <@&${role.id}> can now control playback. Everyone else needs to vote to skip.`
              : "The DJ role was cleared. Everyone can control playback again.",
            "DJ role updated",
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "default-volume") {
      const percent = interaction.options.getInteger("percent", true);
      client.db.updateGuildSettings(guild.id, { defaultVolume: percent });
      await respond(interaction, {
        embeds: [successEmbed(`New players will start at **${percent}%** volume.`, "Default volume updated")],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "announce") {
      const enabled = interaction.options.getBoolean("enabled", true);
      client.db.updateGuildSettings(guild.id, { announceTracks: enabled });
      await respond(interaction, {
        embeds: [
          successEmbed(
            enabled ? "I'll announce each track when it starts." : "Track announcements are now off.",
            "Announcements updated",
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "vote-skip") {
      const enabled = interaction.options.getBoolean("enabled", true);
      const ratio = interaction.options.getNumber("ratio");
      const patch: { voteSkip: boolean; voteSkipRatio?: number } = { voteSkip: enabled };
      if (typeof ratio === "number") patch.voteSkipRatio = ratio;
      const updated = client.db.updateGuildSettings(guild.id, patch);
      await respond(interaction, {
        embeds: [
          successEmbed(
            updated.voteSkip
              ? `Vote skipping is **on** — **${Math.round(updated.voteSkipRatio * 100)}%** of listeners in the voice channel are needed to skip.`
              : "Vote skipping is **off**. Only DJs can skip tracks.",
            "Vote skip updated",
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    if (subcommand === "reset") {
      client.db.resetGuildSettings(guild.id);
      await respond(interaction, {
        embeds: [successEmbed("Every server setting was reset to its default.", "Settings reset")],
        ephemeral: true,
      });
      return;
    }

    throw new UserError("Unknown settings option.");
  },
};

export const statsCommand: Command = {
  category: "Server",
  data: new SlashCommandBuilder().setName("stats").setDescription("Show bot statistics and health"),
  async execute(interaction, client) {
    const guilds = client.guilds.cache;
    const users = guilds.reduce((total, guild) => total + (guild.memberCount ?? 0), 0);
    let activePlayers = 0;
    let queuedTracks = 0;
    for (const player of client.lavalink.players.values()) {
      if (player.queue.current) activePlayers += 1;
      queuedTracks += player.queue.tracks.length + (player.queue.current ? 1 : 0);
    }
    const rssMb = process.memoryUsage().rss / (1024 * 1024);
    const embed = baseEmbed(client.config.embedColor)
      .setTitle("Sada-e-Dil • Statistics")
      .addFields(
        { name: "Servers", value: formatNumber(guilds.size), inline: true },
        { name: "Members", value: formatNumber(users), inline: true },
        { name: "Listening now", value: formatNumber(activePlayers), inline: true },
        { name: "Tracks playing or queued", value: formatNumber(queuedTracks), inline: true },
        { name: "Tracks played all-time", value: formatNumber(client.db.getTracksPlayed()), inline: true },
        { name: "Uptime", value: formatLongDuration(client.uptime ?? 0), inline: true },
        { name: "Lavalink", value: client.lavalink.useable ? "Online" : "Offline", inline: true },
        { name: "Memory (RSS)", value: `${rssMb.toFixed(1)} MB`, inline: true },
      );
    if (client.user) embed.setThumbnail(client.user.displayAvatarURL({ size: 128 }));
    await respond(interaction, { embeds: [embed] });
  },
};

const OPTION_TYPE_NAMES: Record<number, string> = {
  1: "subcommand",
  2: "subcommand group",
  3: "text",
  4: "integer",
  5: "true / false",
  6: "user",
  7: "channel",
  8: "role",
  9: "mentionable",
  10: "number",
  11: "attachment",
};

function describeOption(option: APIApplicationCommandOption, prefix: string, depth = 0): string[] {
  const typeName = OPTION_TYPE_NAMES[option.type] ?? "option";
  const required = "required" in option && option.required ? ", required" : "";
  const indent = depth > 0 ? "  ".repeat(depth) : "";
  const lines = [`${indent}• \`${prefix}${option.name}\` (${typeName}${required}) — ${option.description}`];
  const children = (option as { options?: APIApplicationCommandOption[] }).options;
  if (children) {
    for (const child of children) {
      lines.push(...describeOption(child, prefix, depth + 1));
    }
  }
  return lines;
}

export const helpCommand: Command = {
  category: "Utility",
  data: new SlashCommandBuilder()
    .setName("help")
    .setDescription("Show the command guide or details for one command")
    .addStringOption((option) =>
      option.setName("command").setDescription("A command to explain in detail").setAutocomplete(true),
    ),
  async execute(interaction, client) {
    const name = interaction.options.getString("command");
    if (!name) {
      await respond(interaction, {
        embeds: [buildHelpEmbed("play", client.config.embedColor)],
        ephemeral: true,
      });
      return;
    }
    const command = client.commands.get(name.toLowerCase().replace(/^\//, ""));
    if (!command) throw new UserError("I don't know that command. Try `/help` without an option to see every command.");

    const json = command.data.toJSON();
    const lines: string[] = [`**${command.category}** • \`/${json.name}\``, "", json.description];
    const options = (json.options ?? []) as APIApplicationCommandOption[];
    const subcommands = options.filter((option) => option.type === 1 || option.type === 2);
    if (subcommands.length > 0) {
      lines.push("", "**Subcommands**");
      for (const option of subcommands) {
        const required = "required" in option && option.required ? " (required)" : "";
        lines.push(`• \`/${json.name} ${option.name}\`${required} — ${option.description}`);
        if (Array.isArray(option.options)) {
          for (const child of option.options as APIApplicationCommandOption[]) {
            lines.push(...describeOption(child, "  ", 1));
          }
        }
      }
    } else if (options.length > 0) {
      lines.push("", "**Options**");
      for (const option of options) lines.push(...describeOption(option, ""));
    } else {
      lines.push("", "This command takes no options.");
    }
    const embed = baseEmbed(client.config.embedColor)
      .setTitle(`/${json.name}`)
      .setDescription(lines.join("\n"))
      .setFooter({ text: "/help lists every command" });
    await respond(interaction, { embeds: [embed], ephemeral: true });
  },
  async autocomplete(interaction, client) {
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value ?? "").toLowerCase();
    const matches = [...client.commands.values()]
      .filter((command) => command.data.name.includes(query))
      .slice(0, 25)
      .map((command) => ({ name: `/${command.data.name} — ${command.data.description.slice(0, 80)}`, value: command.data.name }));
    await interaction.respond(matches);
  },
};

export const inviteCommand: Command = {
  category: "Utility",
  data: new SlashCommandBuilder().setName("invite").setDescription("Get a link to add Sada-e-Dil to another server"),
  async execute(interaction, client) {
    const clientId = client.config.discord.clientId ?? client.user?.id;
    if (!clientId) throw new UserError("I couldn't work out my application ID.");
    const permissions = PermissionFlagsBits.ViewChannel |
      PermissionFlagsBits.SendMessages |
      PermissionFlagsBits.EmbedLinks |
      PermissionFlagsBits.AttachFiles |
      PermissionFlagsBits.ReadMessageHistory |
      PermissionFlagsBits.ManageMessages |
      PermissionFlagsBits.Connect |
      PermissionFlagsBits.Speak |
      PermissionFlagsBits.UseExternalEmojis;
    const url = `https://discord.com/api/oauth2/authorize?client_id=${clientId}&permissions=${permissions.toString()}&scope=bot%20applications.commands`;
    const embed = infoEmbed("Invite Sada-e-Dil", `[Add Sada-e-Dil to your server](${url})\n\nSlash commands are registered automatically once I join.`);
    await respond(interaction, { embeds: [embed], ephemeral: true });
  },
};
