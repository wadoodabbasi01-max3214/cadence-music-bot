// Shared cache and argument helpers for Sada-e-Dil's yt-dlp layer.
//
// LavaSrc runs yt-dlp twice for every track: once to load it (-J) and again
// when playback starts (-f bestaudio -J). The load output already contains
// the audio format URLs, so the playback lookup is written to the cache as
// soon as a load succeeds. Lookups run inside a persistent Python worker
// (scripts/ytdlp-daemon.mjs) so the ~1.5s interpreter startup is paid once.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
export const ROOT = path.resolve(path.dirname(SELF), "..");
export const CACHE_DIR = path.join(ROOT, ".cache", "ytdlp");
export const DAEMON_INFO_FILE = path.join(ROOT, ".cache", "ytdlp-daemon.json");
export const TTL_MS = 60 * 60 * 1000;
// Playback entries synthesized from a load output carry URLs that start
// returning 403 for full-range requests after ~13 minutes, so they expire early.
export const SYNTH_TTL_MS = 6 * 60 * 1000;
export const PROTOCOL_VERSION = 5;
export const REFRESH_FLAG = "--sada-refresh";
export const PRUNE_AGE_MS = 6 * 60 * 60 * 1000;
export const LOCK_STALE_MS = 90 * 1000;
export const LOCK_WAIT_MS = 8 * 1000;
export const WARM_LIMIT = 3;

// lavalink filters by protocol: only direct HTTP(S) media URLs can be streamed
// by lavaplayer. Prefer webm (Opus 48 kHz, decoded natively, no resampling)
// over m4a/AAC, which is what plays back softest and cleanest.
export const DIRECT_SELECTOR =
  "bestaudio[protocol^=http][ext=webm]/bestaudio[protocol^=http]/best[protocol^=http]";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function cachePaths(key) {
  const file = path.join(CACHE_DIR, key + ".json");
  return { file, lock: file + ".lock" };
}

export function youtubeVideoId(raw) {
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^(www\.|m\.|music\.)/, "");
    if (host === "youtu.be") return url.pathname.split("/")[1] || null;
    if (host === "youtube.com" || host === "youtube-nocookie.com") {
      if (url.pathname === "/watch") return url.searchParams.get("v") || null;
      const match = url.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)/);
      if (match) return match[1];
    }
  } catch {
    // not a URL
  }
  return null;
}

// A single-video YouTube link is the same lookup whether it arrives as
// youtu.be/ID or youtube.com/watch?v=ID, so key both under the watch URL.
// Links that carry a playlist id keep their own key: the output differs.
function keyArg(arg, index, argv) {
  if (index !== argv.length - 1 || !/^https?:\/\//i.test(arg)) return arg;
  try {
    if (new URL(arg).searchParams.has("list")) return arg;
  } catch {
    return arg;
  }
  const id = youtubeVideoId(arg);
  return id ? watchUrlFor(id) : arg;
}

export function keyOf(argv) {
  return crypto.createHash("sha256").update(`v2\u0001${argv.map(keyArg).join("\u0001")}`).digest("hex");
}

export function isDirectFormat(format) {
  const url = typeof format?.url === "string" ? format.url : "";
  if (!/^https?:\/\//i.test(url) || /manifest\.googlevideo\.com/i.test(url)) return false;
  if (format.protocol && !/^https?$/i.test(format.protocol)) return false;
  return true;
}

export function parseJsonObject(buffer) {
  const text = buffer.toString("utf8").trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isUsableCacheEntry(data) {
  if (data.length > 200000) return true;
  const json = parseJsonObject(data);
  if (!json) return true;
  if (json._type) return true;
  return isDirectFormat(json);
}

export function isSynthesizedEntry(json) {
  return Boolean(json && !json._type && typeof json.url === "string");
}

export function readFresh(file) {
  try {
    const stat = fs.statSync(file);
    const age = Date.now() - stat.mtimeMs;
    const data = fs.readFileSync(file);
    if (data.length === 0) return null;
    const json = parseJsonObject(data);
    // Entries synthesized from load output are never served: their URLs only
    // accept tiny bounded ranges and lavaplayer's requests get 403.
    if (isSynthesizedEntry(json)) return null;
    if (age > TTL_MS) return null;
    if (!isUsableCacheEntry(data)) return null;
    return data;
  } catch {
    return null;
  }
}

export function pruneCache() {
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

export function writeCache(file, buffer) {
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

export function findPython() {
  if (process.platform !== "win32") {
    const candidates = ["/usr/bin/python3", "/usr/local/bin/python3", "/opt/homebrew/bin/python3"];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }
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

export function zipappPath() {
  return path.join(ROOT, ".tools", "yt-dlp-py");
}

export function resolveYtDlp() {
  const zipapp = zipappPath();
  const bin = path.join(ROOT, ".tools", "bin", process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  const python = findPython();
  if (python && fs.existsSync(zipapp)) return { cmd: python, prefix: [zipapp] };
  if (fs.existsSync(bin)) return { cmd: bin, prefix: [] };
  return { cmd: "yt-dlp", prefix: [] };
}

// `-f bestaudio` lets yt-dlp pick HLS manifest formats on some clients; ask
// for a direct HTTP format first so the URL lavaplayer receives is streamable.
export function effectiveArgs(argv) {
  const out = argv.filter((arg) => arg !== REFRESH_FLAG);
  for (let i = 0; i < out.length - 1; i += 1) {
    if (out[i] === "-f" && out[i + 1] === "bestaudio") out[i + 1] = DIRECT_SELECTOR;
  }
  return out;
}

// The playback lookup LavaSrc would run for this load: same flags minus the
// flat/skip flags (and the playlist range LavaSrc only adds on load), with
// `-f bestaudio` before `-J`.
export function playbackArgsFor(loadArgs, url) {
  const derived = [];
  for (let i = 0; i < loadArgs.length; i += 1) {
    const arg = loadArgs[i];
    if (arg === "--flat-playlist" || arg === "--skip-download") continue;
    if (arg === "--playlist-items") {
      i += 1;
      continue;
    }
    if (arg === "-J") derived.push("-f", "bestaudio");
    derived.push(arg);
  }
  derived[derived.length - 1] = url;
  return derived;
}

// yt-dlp's `-f bestaudio` pick: best audio-only format, falling back to muxed.
// Opus/webm wins ties so playback never needs resampling.
export function bestAudioFormat(json) {
  const formats = Array.isArray(json.formats) ? json.formats : [];
  const usable = formats.filter(
    (format) => format && isDirectFormat(format) && format.acodec && format.acodec !== "none",
  );
  if (usable.length === 0) return null;
  const rate = (format) => Number(format.abr ?? format.tbr ?? 0);
  const audioOnly = usable.filter((format) => !format.vcodec || format.vcodec === "none");
  const pool = audioOnly.length > 0 ? audioOnly : usable;
  pool.sort((a, b) => {
    const diff = rate(b) - rate(a);
    if (Math.abs(diff) > 0.5) return diff;
    const aOpus = a.acodec === "opus" || a.ext === "webm" ? 1 : 0;
    const bOpus = b.acodec === "opus" || b.ext === "webm" ? 1 : 0;
    return bOpus - aOpus;
  });
  return pool[0];
}

export function isPlaybackArgs(argv) {
  const index = argv.indexOf("-f");
  return index >= 0 && argv[index + 1] === "bestaudio";
}

export function watchUrlFor(id) {
  return `https://www.youtube.com/watch?v=${id}`;
}

// Playback lookups to start while a load is still running. Load output URLs
// only answer small bounded range requests (lavaplayer gets 403), so a real
// playback lookup is always needed; starting it alongside the load hides its
// latency. Only plain single-video links are speculated.
export function speculativePlaybackTargets(args) {
  if (isPlaybackArgs(args)) return [];
  const source = args[args.length - 1];
  if (typeof source !== "string" || !/^https?:\/\//i.test(source)) return [];
  try {
    if (new URL(source).searchParams.has("list")) return [];
  } catch {
    return [];
  }
  const id = youtubeVideoId(source);
  return id ? [playbackArgsFor(args, watchUrlFor(id))] : [];
}

// Runs after a successful `-J` load. For a single video it returns the playback
// lookup to warm; for a playlist it returns the playback argument lists of the
// first entries so the caller can warm them.
export function afterLoad(args, json) {
  const url = args[args.length - 1];
  const warmTargets = [];
  if (json?._type === "video") {
    const target = json.webpage_url ?? url;
    if (/^https?:\/\//i.test(target)) warmTargets.push(playbackArgsFor(args, target));
    return warmTargets;
  }
  if (json?._type === "playlist" && /^https?:\/\//i.test(url)) {
    const seen = new Set();
    for (const entry of Array.isArray(json.entries) ? json.entries : []) {
      if (seen.size >= WARM_LIMIT) break;
      const id = entry?.id;
      if (typeof id !== "string" || !id) continue;
      const watch = watchUrlFor(id);
      if (seen.has(watch)) continue;
      seen.add(watch);
      warmTargets.push(playbackArgsFor(args, watch));
    }
  }
  return warmTargets;
}

export function readDaemonInfo() {
  try {
    const info = JSON.parse(fs.readFileSync(DAEMON_INFO_FILE, "utf8"));
    if (!info || typeof info.port !== "number") return null;
    return info.version === PROTOCOL_VERSION ? info : null;
  } catch {
    return null;
  }
}

export function runDirect(argv, { inherit = false } = {}) {
  const { cmd, prefix } = resolveYtDlp();
  const fullArgs = [...prefix, ...effectiveArgs(argv)];
  if (inherit) {
    const child = spawn(cmd, fullArgs, { stdio: "inherit", windowsHide: true });
    return new Promise((resolve) => {
      child.on("error", () => resolve({ code: 1, out: Buffer.alloc(0) }));
      child.on("close", (code) => resolve({ code: code ?? 1, out: Buffer.alloc(0) }));
    });
  }
  return new Promise((resolve) => {
    const child = spawn(cmd, fullArgs, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const out = [];
    const err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.on("error", () => resolve({ code: 1, out: Buffer.alloc(0), err: "" }));
    child.on("close", (code) =>
      resolve({ code: code ?? 1, out: Buffer.concat(out), err: Buffer.concat(err).toString("utf8") }),
    );
  });
}
