# Sada-e-Dil — Discord music bot

A self-hosted, unlimited Discord music bot built on **discord.js v14**, **Lavalink v4** (with the `youtube-source` and `LavaSrc` plugins) and TypeScript. No track limits, no queue caps, no paid tier.

## Features

- **Every major source** — YouTube & YouTube Music, Spotify (tracks, albums, playlists, artists), Apple Music, Deezer, SoundCloud, direct audio links, internet radio, and thousands of extra sites through yt-dlp.
- **Interactive now-playing panel** — buttons for previous, pause/resume, skip, stop, loop, shuffle, autoplay, lyrics, queue and disconnect, refreshed automatically as playback progresses.
- **Search picker** — `/search` lists results with a select menu; pick one track, play the top hit, or queue every result at once.
- **Full queue control** — loop off/track/queue, shuffle, move, remove, jump, clear, pagination buttons.
- **DJ mode & vote skip** — optional DJ role, vote-skip threshold for everyone else, configurable per server.
- **20 audio presets** — a warm default EQ (soft bass, gentle treble) so playback never sounds harsh, plus bass boost, nightcore, vaporwave, 8D, karaoke, lo-fi and more, with stacking presets.
- **Fast lookups** — YouTube links resolve in ~2–4s through a persistent yt-dlp worker and cache; upcoming tracks are warmed ahead so skips and track changes start instantly.
- **Synced lyrics** — `/lyrics` with LRCLIB and LavaSrc lookups, paginated view and an optional live-following view while a track plays.
- **Autoplay** — when the queue runs dry, Sada-e-Dil keeps the music going with related tracks from the last song.
- **Library** — favorites, unlimited personal playlists (create, add, remove, play, autocomplete) and play history.
- **24/7 mode** — `/stay` keeps the bot in the voice channel when the queue ends.
- **Radio & TTS** — 20 live stations (Radio Paradise and SomaFM) plus text-to-speech via FloweryTTS.
- **Persistent JSON storage** — settings, playlists, favorites and history survive restarts and are written atomically.
- **Docker ready** — `docker compose` builds both Lavalink (with yt-dlp, YouTube plugin, LavaSrc) and the bot.

## Quick start (local)

Requirements: Node.js 22.12+ and Java 17+ (Java 21 recommended).

```bash
npm install
npm run lavalink:setup      # downloads Lavalink, the YouTube plugin, LavaSrc and yt-dlp into .tools/
cp .env.example .env        # then put your DISCORD_TOKEN in .env
npm run lavalink:start      # terminal 1: starts Lavalink on port 2333
npm run dev                 # terminal 2: starts the bot in watch mode
```

Production build:

```bash
npm run build
npm start
```

The bot registers its slash commands automatically on startup. A fresh global registration can take a moment to appear in Discord; set `DISCORD_DEV_GUILD_ID` to a test server for instant updates, or run `npm run commands:deploy`.

Create the bot at <https://discord.com/developers/applications>, enable the **Server Members** intent if you want member counts in `/stats`, and invite it with the `bot` and `applications.commands` scopes (the `/invite` command builds a ready link once the bot is running).

## Quick start (Docker)

```bash
cp .env.example .env        # fill in DISCORD_TOKEN and any optional keys
docker compose up -d --build
```

This starts a Lavalink container (with yt-dlp installed) and the bot container sharing a `bot-data` volume at `/app/data`.

## Configuration

All settings live in `.env` (see `.env.example` for the full annotated list).

| Variable | Default | Purpose |
| --- | --- | --- |
| `DISCORD_TOKEN` | — | **Required.** Bot token. |
| `DISCORD_CLIENT_ID` | auto | Application ID for `/invite` and deploy script. |
| `DISCORD_DEV_GUILD_ID` | empty | Register commands to one guild instantly. |
| `DEFAULT_SEARCH_PLATFORM` | `ytsearch` | Default backend for plain-text searches. |
| `LAVALINK_HOST` / `LAVALINK_PORT` / `LAVALINK_PASSWORD` | `127.0.0.1` / `2333` / `youshallnotpass` | Lavalink connection. |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | empty | Enables direct Spotify resolving/playlists in LavaSrc. |
| `APPLE_MUSIC_TOKEN` / `APPLE_MUSIC_COUNTRY` | empty / `US` | Optional Apple Music media API token. |
| `DATA_DIR` | `./data` | JSON database location. |
| `LEAVE_TIMEOUT_MS` | `300000` | Idle time in milliseconds before leaving an empty queue (0 = leave right away). |
| `AUTOPLAY_DEFAULT` | `true` | Autoplay default for servers. |
| `VOTE_SKIP_RATIO` | `0.5` | Default vote-skip share. |

### Music source notes

- **YouTube / YouTube Music** — works out of the box with the bundled `youtube-source` plugin (`MUSIC`, `ANDROID_VR`, `WEB`, `WEBEMBEDDED`, `IOS` clients).
- **Spotify** — add `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` (from <https://developer.spotify.com/dashboard>) for full playlist/album resolving. Without credentials, Sada-e-Dil reads Spotify's public embed metadata and matches each track on YouTube Music, so links still work.
- **Apple Music** — works without a token through LavaSrc; set `APPLE_MUSIC_TOKEN` to improve reliability.
- **Deezer** — LavaSrc 4.8 refuses to boot with Deezer enabled unless an ARL token is supplied, so Deezer is disabled in `lavalink/application.yml`. Deezer links are still supported through Sada-e-Dil's built-in public API fallback (track, album, playlist, artist).
- **SoundCloud** — Lavalink's built-in SoundCloud source can fail on tracks depending on SoundCloud's API. When that happens (or when `scsearch:` returns nothing), Sada-e-Dil reads the public SoundCloud oEmbed metadata and matches the track on YouTube Music, so links still queue.
- **Radio** — `/radio` lists Radio Paradise and SomaFM streams played through Lavalink's HTTP source.
- **Everything else** — yt-dlp handles Bandcamp, Vimeo, Twitch and many more. The launcher uses `.tools/bin/yt-dlp` when present or `YTDLP_PATH` when set; the Docker image installs yt-dlp with pip.

## Commands (35)

**Playback**

| Command | What it does |
| --- | --- |
| `/play <query>` | Play a link or search, optionally from a chosen source. |
| `/search <query>` | Search and pick from an interactive list. |
| `/pause`, `/resume` | Pause or resume playback. |
| `/skip [amount]` | Skip tracks (vote skip for non-DJs). |
| `/previous` | Go back to the previous track. |
| `/stop`, `/disconnect` | Stop playback or leave voice. |
| `/nowplaying` | Show the current track and controls. |
| `/seek <time>`, `/forward <time>`, `/rewind <time>` | Jump around inside the current track. |
| `/replay` | Restart the current track. |
| `/volume <%>` | Change volume (0–100). |
| `/grab` | Save the current track to your DMs. |
| `/tts <text>` | Speak text in your voice channel. |

**Queue**

| Command | What it does |
| --- | --- |
| `/queue [page]` | Show the queue. |
| `/loop <mode>` | Repeat off, track or queue. |
| `/shuffle` | Shuffle upcoming tracks. |
| `/autoplay` | Toggle autoplay. |
| `/remove`, `/move`, `/jump`, `/clear` | Edit the queue. |
| `/stay` | Toggle 24/7 mode. |
| `/radio [station]` | Play a live station (Radio Paradise, SomaFM). |

**Sound & lyrics**

| Command | What it does |
| --- | --- |
| `/filter <preset>` | Apply or clear an audio filter. |
| `/lyrics [query]` | Fetch lyrics with synced view. |

**Library**

| Command | What it does |
| --- | --- |
| `/favorite <add/remove/list/play>` | Manage favorites. |
| `/playlist <create/delete/list/show/play/add/remove>` | Manage personal playlists. |
| `/history [clear]` | View or clear play history. |

**Server & utility**

| Command | What it does |
| --- | --- |
| `/settings <view/dj-role/default-volume/announce/vote-skip/reset>` | Per-server configuration (Manage Server). |
| `/stats` | Bot statistics and Lavalink health. |
| `/help [command]` | Command guide and per-command details. |
| `/invite` | Invite link for other servers. |

## Project layout

```
src/
  bot/            client, events, interactions, component handler, UI (embeds, panels, lyrics)
  commands/       35 slash commands, grouped by category
  music/          Lavalink manager, resolver, fallbacks, autoplay, filters, lyrics, playback helpers
  services/       JSON database
  utils/          duration, formatting, source parsing, session store, errors
scripts/          Lavalink downloader/launcher, Java discovery
lavalink/         application.yml and Dockerfile
```

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Run the bot with hot reload. |
| `npm run build` / `npm start` | Compile to `dist/` and run the build. |
| `npm run typecheck` | TypeScript check without emitting. |
| `npm test` | Run Vitest (the repository currently ships no test files; add them under `tests/`). |
| `npm run lavalink:setup` | Download Lavalink, plugins and yt-dlp. |
| `npm run lavalink:start` | Launch Lavalink with the bundled Java or `JAVA_HOME`. |
| `npm run commands:deploy` | Push slash commands without starting the bot. |

## Troubleshooting

- **"Lavalink isn't connected"** — make sure `npm run lavalink:start` (or the `lavalink` container) is running and the host/port/password match `lavalink/application.yml`.
- **No slash commands show up** — global registration can lag; set `DISCORD_DEV_GUILD_ID` to your server ID and restart, or run `npm run commands:deploy`.
- **Spotify playlists only queue a few tracks** — set `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` for full resolving.
- **A site fails to load** — confirm yt-dlp is reachable (`YTDLP_PATH` or `.tools/bin/yt-dlp`). On Windows, some sandboxed terminals block the standalone yt-dlp binary; running it from a normal terminal or using Docker avoids this.
- **Java not found** — install Temurin 21, set `JAVA_HOME`, place a JRE in `.tools/jre21/`, or use Docker.
- **Playback stutters or disconnects** — check the Lavalink log output; raise `LAVALINK_MEMORY` if the JVM runs out of heap.
