import type { Track } from "lavalink-client";
import type { LyricsDocument } from "../music/lyrics.js";
import { SessionStore } from "../utils/session-store.js";

export interface SearchSession {
  userId: string;
  guildId: string;
  query: string;
  tracks: Track[];
  createdAt: number;
}

export interface LyricsSession {
  userId: string;
  guildId: string;
  doc: LyricsDocument;
  createdAt: number;
}

export interface PlaylistSession {
  userId: string;
  guildId: string;
  tracks: Track[];
  sourceUrl?: string;
  createdAt: number;
}

export type SearchSessionStore = SessionStore<SearchSession>;
export type LyricsSessionStore = SessionStore<LyricsSession>;
export type PlaylistSessionStore = SessionStore<PlaylistSession>;
