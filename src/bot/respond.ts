import { MessageFlags, type ChatInputCommandInteraction, type InteractionEditReplyOptions, type InteractionReplyOptions } from "discord.js";

export interface ReplyPayload {
  embeds?: InteractionReplyOptions["embeds"];
  components?: InteractionReplyOptions["components"];
  content?: string;
  ephemeral?: boolean;
}

export async function respond(
  interaction: ChatInputCommandInteraction,
  payload: ReplyPayload,
): Promise<unknown> {
  const base: InteractionReplyOptions = {};
  if (payload.embeds) base.embeds = payload.embeds;
  if (payload.components) base.components = payload.components;
  if (payload.content) base.content = payload.content;

  if (payload.ephemeral) {
    if (interaction.deferred) {
      return interaction.editReply(base as InteractionEditReplyOptions);
    }
    if (interaction.replied) {
      return interaction.followUp({ ...base, flags: MessageFlags.Ephemeral });
    }
    return interaction.reply({ ...base, flags: MessageFlags.Ephemeral });
  }

  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(base as InteractionEditReplyOptions);
  }
  return interaction.reply(base);
}
