import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { errorMessage } from "../utils/errors.js";
import { logger } from "../logger.js";

const log = logger.child("prefetch");

// When LavaSrc starts a track it re-runs yt-dlp for the track's URL, which
// takes 5-16s on YouTube — past lavaplayer's 10s "stuck" limit, which skips
// the track. scripts/ytdlp-run.mjs caches lookups, so warming the next queued
// track while the current one plays makes every transition instant.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const WARM_TTL_MS = 5 * 60 * 1000;
const WARM_MAX = 200;

let playbackArgs: string[] | null | undefined;

function parsePlaybackArgs(): string[] | null {
  try {
    const lines = fs
      .readFileSync(path.join(ROOT, "lavalink", "application.yml"), "utf8")
      .split(/\r?\n/);
    const keyIndex = lines.findIndex((line) => /^\s*customPlaybackArgs:\s*$/.test(line));
    const header = keyIndex >= 0 ? lines[keyIndex] : undefined;
    if (!header) return null;
    const keyIndent = header.length - header.trimStart().length;
    const args: string[] = [];
    for (const line of lines.slice(keyIndex + 1)) {
      if (!line.trim() || line.trim().startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;
      if (indent <= keyIndent) break;
      const item = /^\s*-\s+(?:"([^"]*)"|'([^']*)'|(.*))\s*$/.exec(line);
      if (!item) break;
      const value = item[1] ?? item[2] ?? item[3];
      if (value === undefined) break;
      args.push(value);
    }
    return args.length > 0 ? args : null;
  } catch {
    return null;
  }
}

function runnerCommand(): string | null {
  const runner =
    process.platform === "win32"
      ? path.join(ROOT, "scripts", "ytdlp.exe")
      : path.join(ROOT, "scripts", "ytdlp-run.sh");
  return fs.existsSync(runner) ? runner : null;
}

const warmed = new Map<string, number>();

export function warmPlayback(uri: string | undefined | null): void {
  if (!uri || !/^https?:\/\//i.test(uri)) return;
  if (playbackArgs === undefined) playbackArgs = parsePlaybackArgs();
  if (!playbackArgs) return;
  const runner = runnerCommand();
  if (!runner) return;

  const now = Date.now();
  if (warmed.size > WARM_MAX) {
    for (const [key, time] of warmed) {
      if (now - time > WARM_TTL_MS) warmed.delete(key);
    }
  }
  if (now - (warmed.get(uri) ?? 0) < WARM_TTL_MS) return;
  warmed.set(uri, now);

  try {
    const child = spawn(runner, [...playbackArgs, uri], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch (error) {
    log.debug(`Playback warm-up failed: ${errorMessage(error)}`);
  }
}
