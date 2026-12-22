// Runs yt-dlp for Lavalink's LavaSrc plugin, with a disk cache of `-J` lookups.
//
// LavaSrc runs yt-dlp twice for every track: once to load it, and again when
// playback starts. That second run takes 5-16s on YouTube, while lavaplayer
// declares a track "stuck" after 10s of silence and the bot skips it. The load
// output already contains the audio format URLs, so on a successful load this
// wrapper writes the playback lookup to the cache immediately; queued tracks
// are warmed in the background. Identical concurrent lookups share one run.
//
// Usage: node scripts/ytdlp-run.mjs <yt-dlp args...>
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), "..");
const CACHE_DIR = path.join(ROOT, ".cache", "ytdlp");
const TTL_MS = 60 * 60 * 1000;
const PRUNE_AGE_MS = 6 * 60 * 60 * 1000;
const LOCK_STALE_MS = 90 * 1000;
const LOCK_WAIT_MS = 8 * 1000;
const WARM_LIMIT = 2;

const args = process.argv.slice(2);
const isDump = args.includes("-J");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cachePaths(key) {
  const file = path.join(CACHE_DIR, key + ".json");
  return { file, lock: file + ".lock" };
}

function keyOf(argv) {
  return crypto.createHash("sha256").update(argv.join("\u0001")).digest("hex");
}

// lavaplayer can only stream direct HTTP media URLs. YouTube's HLS manifest
// URLs (m3u8_native / manifest.googlevideo.com) answer HTTP 400 there, so a
// cached playback entry pointing at one is treated as a miss.
function isDirectFormat(format) {
  const url = typeof format?.url === "string" ? format.url : "";
  if (!/^https?:\/\//i.test(url) || /manifest\.googlevideo\.com/i.test(url)) return false;
  if (format.protocol && !/^https?$/i.test(format.protocol)) return false;
  return true;
}

function isUsableCacheEntry(data) {
  if (data.length > 200000) return true;
  const json = parseJsonObject(data);
  if (!json) return true;
  if (json._type) return true;
  return isDirectFormat(json);
}

function readFresh(file) {
  try {
    const stat = fs.statSync(file);
    if (Date.now() - stat.mtimeMs > TTL_MS) return null;
    const data = fs.readFileSync(file);
    if (data.length === 0 || !isUsableCacheEntry(data)) return null;
    return data;
  } catch {
    return null;
  }
}

function pruneCache() {
  let names;
  try {
    names = fs.readdirSync(CACHE_DIR);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    const full = path.join(CACHE_DIR, name);
    try {
      if (now - fs.statSync(full).mtimeMs > PRUNE_AGE_MS) fs.unlinkSync(full);
    } catch {
      // another process may be removing it
    }
  }
}

function writeCache(file, buffer) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, buffer);
  try {
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
  pruneCache();
}

function findPython() {
  const local = process.env.LOCALAPPDATA;
  const candidates = [
    local && path.join(local, "Programs", "Python", "Python312", "python.exe"),
    local && path.join(local, "Programs", "Python", "Python311", "python.exe"),
    local && path.join(local, "Programs", "Python", "Python313", "python.exe"),
    local && path.join(local, "Python", "pythoncore-3.14-64", "python.exe"),
    "C:/Python312/python.exe",
    "C:/Python311/python.exe",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveYtDlp() {
  const zipapp = path.join(ROOT, ".tools", "yt-dlp-py");
  const bin = path.join(ROOT, ".tools", "bin", process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  const python = findPython();
  if (python && fs.existsSync(zipapp)) return { cmd: python, prefix: [zipapp] };
  if (fs.existsSync(bin)) return { cmd: bin, prefix: [] };
  return { cmd: "yt-dlp", prefix: [] };
}

const DIRECT_SELECTOR = "bestaudio[protocol^=http]/best[protocol^=http]/bestaudio";

// `-f bestaudio` lets yt-dlp pick HLS manifest formats on some clients; ask
// for a direct HTTP format first so the URL lavaplayer receives is streamable.
function effectiveArgs(argv) {
  const out = [...argv];
  for (let i = 0; i < out.length - 1; i += 1) {
    if (out[i] === "-f" && out[i + 1] === "bestaudio") out[i + 1] = DIRECT_SELECTOR;
  }
  return out;
}

function runInherit() {
  const { cmd, prefix } = resolveYtDlp();
  const child = spawn(cmd, [...prefix, ...effectiveArgs(args)], { stdio: "inherit", windowsHide: true });
  child.on("error", () => process.exit(1));
  child.on("close", (code) => process.exit(code ?? 1));
}

function runCapture() {
  const { cmd, prefix } = resolveYtDlp();
  return new Promise((resolve) => {
    const child = spawn(cmd, [...prefix, ...effectiveArgs(args)], {
      stdio: ["ignore", "pipe", "inherit"],
      windowsHide: true,
    });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.on("error", () => resolve({ code: 1, out: Buffer.alloc(0) }));
    child.on("close", (code) => resolve({ code: code ?? 1, out: Buffer.concat(chunks) }));
  });
}

function parseJsonObject(buffer) {
  const text = buffer.toString("utf8").trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// The playback lookup LavaSrc would run for this load: same flags minus the
// flat/skip flags, with `-f bestaudio` before `-J`.
function playbackArgsFor(loadArgs, url) {
  const derived = [];
  for (const arg of loadArgs) {
    if (arg === "--flat-playlist" || arg === "--skip-download") continue;
    if (arg === "-J") derived.push("-f", "bestaudio");
    derived.push(arg);
  }
  derived[derived.length - 1] = url;
  return derived;
}

// yt-dlp's `-f bestaudio` pick: best audio-only format, falling back to muxed.
function bestAudioFormat(json) {
  const formats = Array.isArray(json.formats) ? json.formats : [];
  const usable = formats.filter((format) => format && isDirectFormat(format) && format.acodec && format.acodec !== "none");
  if (usable.length === 0) return null;
  const rate = (format) => Number(format.abr ?? format.tbr ?? 0);
  const audioOnly = usable.filter((format) => !format.vcodec || format.vcodec === "none");
  const pool = audioOnly.length > 0 ? audioOnly : usable;
  pool.sort((a, b) => rate(b) - rate(a));
  return pool[0];
}

function synthesizePlaybackEntry(format) {
  const entry = { url: format.url, ext: format.ext ?? "mp4" };
  if (typeof format.filesize === "number") entry.filesize = format.filesize;
  else if (typeof format.filesize_approx === "number") entry.filesize = format.filesize_approx;
  return Buffer.from(JSON.stringify(entry), "utf8");
}

function isPlaybackArgs(argv) {
  const index = argv.indexOf("-f");
  return index >= 0 && argv[index + 1] === "bestaudio";
}

function warm(url) {
  const playbackArgs = playbackArgsFor(args, url);
  try {
    const child = spawn(process.execPath, [SELF, ...playbackArgs], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    // best effort
  }
}

function afterLoad(json, out) {
  const url = args[args.length - 1];
  if (json._type === "video") {
    const format = bestAudioFormat(json);
    const target = (json.webpage_url ?? url);
    if (format && /^https?:\/\//i.test(target)) {
      const playback = playbackArgsFor(args, target);
      const { file } = cachePaths(keyOf(playback));
      writeCache(file, synthesizePlaybackEntry(format));
    }
    return;
  }
  if (json._type === "playlist" && /^https?:\/\//i.test(url)) {
    const seen = new Set();
    for (const entry of Array.isArray(json.entries) ? json.entries : []) {
      if (seen.size >= WARM_LIMIT) break;
      const id = entry?.id;
      if (typeof id !== "string" || !id) continue;
      const watch = `https://www.youtube.com/watch?v=${id}`;
      if (seen.has(watch)) continue;
      seen.add(watch);
      warm(watch);
    }
  }
}

async function acquire(cacheFile, lockFile) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (true) {
    const hit = readFresh(cacheFile);
    if (hit) return { hit };
    try {
      const fd = fs.openSync(lockFile, "wx");
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return { locked: true };
    } catch (error) {
      if (error?.code !== "EEXIST") return { locked: true };
      try {
        const stat = fs.statSync(lockFile);
        if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockFile);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) return { locked: true, force: true };
      await sleep(400);
    }
  }
}

async function main() {
  if (!isDump) {
    runInherit();
    return;
  }

  const key = keyOf(args);
  const { file, lock } = cachePaths(key);
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const { hit, locked, force } = await acquire(file, lock);
  if (hit) {
    process.stdout.write(hit);
    process.exit(0);
  }

  try {
    const { code, out } = await runCapture();
    process.stdout.write(out);
    const json = code === 0 ? parseJsonObject(out) : null;
    if (json) {
      writeCache(file, out);
      if (!isPlaybackArgs(args)) afterLoad(json, out);
    }
    process.exitCode = code;
  } finally {
    if (locked && !force) {
      try {
        fs.unlinkSync(lock);
      } catch {
        // ignore
      }
    }
  }
}

void main();
