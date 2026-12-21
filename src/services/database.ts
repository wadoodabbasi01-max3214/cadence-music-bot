import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Track } from "lavalink-client";

export interface SavedTrack {
  title: string;
  author: string;
  uri: string;
  identifier: string;
  sourceName: string;
  duration: number;
  artworkUrl?: string;
  isrc?: string;
  isStream?: boolean;
}

export interface FavoriteEntry extends SavedTrack {
  addedAt: number;
}

export interface HistoryEntry extends SavedTrack {
  playedAt: number;
  guildId: string;
}

export interface UserPlaylist {
  id: string;
  name: string;
  description: string;
  tracks: SavedTrack[];
  createdAt: number;
  updatedAt: number;
}

export interface UserData {
  favorites: FavoriteEntry[];
  history: HistoryEntry[];
  playlists: UserPlaylist[];
}

export interface GuildSettings {
  djRoleId: string | null;
  defaultVolume: number;
  autoplay: boolean;
  announceTracks: boolean;
  stay247: boolean;
  voteSkip: boolean;
  voteSkipRatio: number;
}

export interface DatabaseData {
  version: 1;
  guilds: Record<string, Partial<GuildSettings>>;
  users: Record<string, Partial<UserData>>;
  stats: {
    tracksPlayed: number;
  };
}

export const DEFAULT_GUILD_SETTINGS: GuildSettings = {
  djRoleId: null,
  defaultVolume: 80,
  autoplay: true,
  announceTracks: true,
  stay247: false,
  voteSkip: true,
  voteSkipRatio: 0.5,
};

const MAX_VOLUME = 1000;

export function emptyUserData(): UserData {
  return { favorites: [], history: [], playlists: [] };
}

export function trackToSaved(track: Track | { info: Track["info"] }): SavedTrack {
  const info = track.info;
  const saved: SavedTrack = {
    title: info.title,
    author: info.author,
    uri: info.uri,
    identifier: info.identifier,
    sourceName: info.sourceName,
    duration: info.duration,
  };
  if (info.artworkUrl) saved.artworkUrl = info.artworkUrl;
  if (info.isrc) saved.isrc = info.isrc;
  if (info.isStream) saved.isStream = true;
  return saved;
}

export class Database {
  private data: DatabaseData;
  private readonly filePath: string;
  private writeTimer: NodeJS.Timeout | undefined;
  private dirty = false;

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, "db.json");
    this.data = this.load();
  }

  private load(): DatabaseData {
    if (!fs.existsSync(this.filePath)) return this.empty();
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<DatabaseData>;
      return {
        version: 1,
        guilds: parsed.guilds && typeof parsed.guilds === "object" ? parsed.guilds : {},
        users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
        stats: {
          tracksPlayed:
            typeof parsed.stats?.tracksPlayed === "number" && Number.isFinite(parsed.stats.tracksPlayed)
              ? parsed.stats.tracksPlayed
              : 0,
        },
      };
    } catch {
      const backup = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        fs.copyFileSync(this.filePath, backup);
      } catch {
        // Best-effort backup; start from a clean state either way.
      }
      return this.empty();
    }
  }

  private empty(): DatabaseData {
    return { version: 1, guilds: {}, users: {}, stats: { tracksPlayed: 0 } };
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = undefined;
      this.flushSync();
    }, 100);
    this.writeTimer.unref?.();
  }

  flushSync(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = undefined;
    }
    if (!this.dirty) return;
    fs.mkdirSync(this.dataDir, { recursive: true });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data, null, 2), "utf8");
    fs.renameSync(temp, this.filePath);
    this.dirty = false;
  }

  // ---- Guild settings -----------------------------------------------------

  getGuildSettings(guildId: string): GuildSettings {
    const stored = this.data.guilds[guildId] ?? {};
    const merged: GuildSettings = {
      ...DEFAULT_GUILD_SETTINGS,
      ...stored,
    };
    return {
      ...merged,
      defaultVolume: Math.min(MAX_VOLUME, Math.max(0, Math.round(merged.defaultVolume))),
      voteSkipRatio: Math.min(1, Math.max(0, merged.voteSkipRatio)),
    };
  }

  updateGuildSettings(guildId: string, patch: Partial<GuildSettings>): GuildSettings {
    const current = this.getGuildSettings(guildId);
    const next: GuildSettings = { ...current, ...patch };
    next.defaultVolume = Math.min(MAX_VOLUME, Math.max(0, Math.round(next.defaultVolume)));
    next.voteSkipRatio = Math.min(1, Math.max(0, next.voteSkipRatio));
    this.data.guilds[guildId] = next;
    this.scheduleSave();
    return next;
  }

  resetGuildSettings(guildId: string): GuildSettings {
    delete this.data.guilds[guildId];
    this.scheduleSave();
    return this.getGuildSettings(guildId);
  }

  // ---- Users --------------------------------------------------------------

  private ensureUser(userId: string): UserData {
    const existing = this.data.users[userId];
    const user: UserData = {
      favorites: Array.isArray(existing?.favorites) ? existing.favorites : [],
      history: Array.isArray(existing?.history) ? existing.history : [],
      playlists: Array.isArray(existing?.playlists) ? existing.playlists : [],
    };
    this.data.users[userId] = user;
    return user;
  }

  private peekUser(userId: string): UserData | undefined {
    const existing = this.data.users[userId];
    if (!existing) return undefined;
    return {
      favorites: Array.isArray(existing.favorites) ? existing.favorites : [],
      history: Array.isArray(existing.history) ? existing.history : [],
      playlists: Array.isArray(existing.playlists) ? existing.playlists : [],
    };
  }

  // ---- Favorites ----------------------------------------------------------

  getFavorites(userId: string): FavoriteEntry[] {
    return this.peekUser(userId)?.favorites ?? [];
  }

  addFavorite(userId: string, track: SavedTrack): { added: boolean; entry: FavoriteEntry } {
    const user = this.ensureUser(userId);
    const existing = user.favorites.find((entry) => entry.uri === track.uri);
    if (existing) return { added: false, entry: existing };
    const entry: FavoriteEntry = { ...track, addedAt: Date.now() };
    user.favorites.unshift(entry);
    this.scheduleSave();
    return { added: true, entry };
  }

  removeFavorite(userId: string, predicate: (entry: FavoriteEntry) => boolean): FavoriteEntry | undefined {
    const user = this.peekUser(userId);
    if (!user) return undefined;
    const index = user.favorites.findIndex(predicate);
    if (index === -1) return undefined;
    const [removed] = user.favorites.splice(index, 1);
    this.data.users[userId] = user;
    this.scheduleSave();
    return removed;
  }

  // ---- History ------------------------------------------------------------

  getHistory(userId: string): HistoryEntry[] {
    return this.peekUser(userId)?.history ?? [];
  }

  recordPlayed(userId: string, guildId: string, track: SavedTrack): void {
    const user = this.ensureUser(userId);
    user.history.unshift({ ...track, guildId, playedAt: Date.now() });
    this.data.stats.tracksPlayed += 1;
    this.scheduleSave();
  }

  clearHistory(userId: string): void {
    const user = this.peekUser(userId);
    if (!user) return;
    user.history = [];
    this.data.users[userId] = user;
    this.scheduleSave();
  }

  // ---- Playlists ----------------------------------------------------------

  getPlaylists(userId: string): UserPlaylist[] {
    return this.peekUser(userId)?.playlists ?? [];
  }

  findPlaylist(userId: string, nameOrId: string): UserPlaylist | undefined {
    const needle = nameOrId.trim().toLowerCase();
    return this.getPlaylists(userId).find(
      (playlist) => playlist.id.toLowerCase() === needle || playlist.name.toLowerCase() === needle,
    );
  }

  createPlaylist(userId: string, name: string, description = ""): UserPlaylist | null {
    const user = this.ensureUser(userId);
    const cleanName = name.trim().slice(0, 60);
    if (!cleanName) return null;
    if (user.playlists.some((playlist) => playlist.name.toLowerCase() === cleanName.toLowerCase())) {
      return null;
    }
    const now = Date.now();
    const playlist: UserPlaylist = {
      id: randomBytes(4).toString("hex"),
      name: cleanName,
      description: description.trim().slice(0, 200),
      tracks: [],
      createdAt: now,
      updatedAt: now,
    };
    user.playlists.push(playlist);
    this.scheduleSave();
    return playlist;
  }

  deletePlaylist(userId: string, nameOrId: string): UserPlaylist | undefined {
    const user = this.peekUser(userId);
    if (!user) return undefined;
    const needle = nameOrId.trim().toLowerCase();
    const index = user.playlists.findIndex(
      (playlist) => playlist.id.toLowerCase() === needle || playlist.name.toLowerCase() === needle,
    );
    if (index === -1) return undefined;
    const [removed] = user.playlists.splice(index, 1);
    this.data.users[userId] = user;
    this.scheduleSave();
    return removed;
  }

  addTracksToPlaylist(
    userId: string,
    playlistId: string,
    tracks: SavedTrack[],
  ): { playlist: UserPlaylist | undefined; added: number; skipped: number } {
    const user = this.ensureUser(userId);
    const playlist = user.playlists.find((item) => item.id === playlistId);
    if (!playlist) return { playlist: undefined, added: 0, skipped: 0 };
    const existingUris = new Set(playlist.tracks.map((track) => track.uri));
    let added = 0;
    let skipped = 0;
    for (const track of tracks) {
      if (existingUris.has(track.uri)) {
        skipped += 1;
        continue;
      }
      existingUris.add(track.uri);
      playlist.tracks.push(track);
      added += 1;
    }
    if (added > 0) {
      playlist.updatedAt = Date.now();
      this.scheduleSave();
    }
    return { playlist, added, skipped };
  }

  removeTrackFromPlaylist(
    userId: string,
    playlistId: string,
    predicate: (track: SavedTrack, index: number) => boolean,
  ): { playlist: UserPlaylist | undefined; removed: SavedTrack | undefined } {
    const user = this.peekUser(userId);
    if (!user) return { playlist: undefined, removed: undefined };
    const playlist = user.playlists.find((item) => item.id === playlistId);
    if (!playlist) return { playlist: undefined, removed: undefined };
    const index = playlist.tracks.findIndex(predicate);
    if (index === -1) return { playlist, removed: undefined };
    const [removed] = playlist.tracks.splice(index, 1);
    playlist.updatedAt = Date.now();
    this.data.users[userId] = user;
    this.scheduleSave();
    return { playlist, removed };
  }

  // ---- Global stats -------------------------------------------------------

  getTracksPlayed(): number {
    return this.data.stats.tracksPlayed;
  }
}
