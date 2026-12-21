import type { EmbedBuilder } from "discord.js";
import type { LyricsDocument } from "../../music/lyrics.js";
import { lyricsLinesAsText, paginateLyrics } from "../../music/lyrics.js";
import { cleanLabel, safeHttpUrl } from "../../utils/format.js";
import { baseEmbed, DEFAULT_COLOR } from "./embeds.js";

export const LYRICS_PAGE_CHARS = 3500;

export function lyricsPages(doc: LyricsDocument): string[] {
  return paginateLyrics(lyricsLinesAsText(doc), LYRICS_PAGE_CHARS);
}

export function buildLyricsPageEmbed(
  doc: LyricsDocument,
  track: { info: { title: string; uri: string } },
  pageIndex: number,
  pages: string[],
  color = DEFAULT_COLOR,
): EmbedBuilder {
  const page = Math.min(Math.max(0, pageIndex), Math.max(0, pages.length - 1));
  const embed = baseEmbed(color)
    .setTitle(`Lyrics • ${cleanLabel(doc.title || track.info.title, 80)}`)
    .setDescription(pages[page] ?? "No lyrics found.");
  const url = safeHttpUrl(track.info.uri);
  if (url) embed.setURL(url);
  const artist = doc.artist || "Unknown artist";
  embed.setFooter({
    text: `Page ${page + 1} of ${pages.length} • ${doc.provider} • ${cleanLabel(artist, 50)}`,
  });
  return embed;
}
