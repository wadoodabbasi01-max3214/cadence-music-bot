import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { findJava, ROOT } from "./java.mjs";

const LAVALINK_DIR = path.join(ROOT, "lavalink");
const isWindows = process.platform === "win32";
const jarPath = path.join(LAVALINK_DIR, "Lavalink.jar");

if (!fs.existsSync(jarPath)) {
  console.error("Lavalink.jar is missing. Run `npm run lavalink:setup` first, or use `docker compose up -d --build`.");
  process.exit(1);
}

const java = findJava({ minMajor: 17 });
if (!java) {
  console.error("Lavalink needs Java 17 or newer, but none was found on PATH.");
  console.error("Install Temurin 21 (https://adoptium.net), set JAVA_HOME, or use Docker: docker compose up -d --build");
  console.error("You can also point LAVALINK_JAVA at a java executable, or extract a JRE into .tools/jre21/.");
  process.exit(1);
}

const memory = process.env.LAVALINK_MEMORY ?? "512m";
const env = { ...process.env };

// yt-dlp ships as a PyInstaller binary that unpacks itself into %TEMP% on every
// run. When the system temp folder is not writable (sandboxed shells, locked-down
// accounts) it dies with "Failed to create parent directory structure" before it
// even starts, so give the engine a temp folder we know is writable.
const engineTmp = path.join(LAVALINK_DIR, "tmp");
fs.mkdirSync(engineTmp, { recursive: true });
env.TEMP = engineTmp;
env.TMP = engineTmp;

// Prefer the project-local yt-dlp installed by `npm run lavalink:setup`.
const bundledYtDlp = path.join(ROOT, ".tools", "bin", isWindows ? "yt-dlp.exe" : "yt-dlp");
if (!env.YTDLP_PATH && fs.existsSync(bundledYtDlp)) {
  env.YTDLP_PATH = bundledYtDlp;
}

// On Windows, a .cmd launcher is run through cmd.exe by Java, and cmd.exe
// splits arguments at '&' — so URLs like "...watch?v=X&list=Y" break. Prefer
// the compiled shim (scripts/ytdlp.cs, built with the csc.exe that ships with
// Windows) whenever yt-dlp would otherwise go through the .cmd wrapper.
function ensureYtdlpShim() {
  if (!isWindows) return null;
  const source = path.join(ROOT, "scripts", "ytdlp.cs");
  const exe = path.join(ROOT, "scripts", "ytdlp.exe");
  if (!fs.existsSync(source)) return null;
  if (fs.existsSync(exe) && fs.statSync(exe).mtimeMs >= fs.statSync(source).mtimeMs) return exe;
  const csc = [
    "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe",
    "C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe",
  ].find((candidate) => fs.existsSync(candidate));
  if (!csc) return null;
  const result = spawnSync(csc, ["/nologo", "/target:exe", `/out:${exe}`, source], { windowsHide: true, stdio: "ignore" });
  if (result.status === 0 && fs.existsSync(exe)) {
    console.log(`Built yt-dlp shim: ${exe}`);
    return exe;
  }
  console.error("Could not build the yt-dlp shim; falling back to ytdlp.cmd.");
  return null;
}

if (isWindows && (!env.YTDLP_PATH || /ytdlp\.cmd$/i.test(env.YTDLP_PATH))) {
  env.YTDLP_PATH = ensureYtdlpShim() ?? env.YTDLP_PATH ?? path.join(ROOT, "scripts", "ytdlp.cmd");
}

// On Linux/macOS point the engine at the cache wrapper (ytdlp-run.mjs) so
// playback lookups are instant there too.
if (!isWindows && fs.existsSync(path.join(ROOT, "scripts", "ytdlp-run.sh"))) {
  const wrapper = path.join(ROOT, "scripts", "ytdlp-run.sh");
  try {
    fs.chmodSync(wrapper, 0o755);
  } catch {
    // best effort
  }
  env.YTDLP_PATH = wrapper;
}

console.log(`Starting Lavalink with ${java.path} (Java ${java.major})`);
console.log(`Lavalink directory: ${LAVALINK_DIR}`);

const child = spawn(
  java.path,
  ["-Xms128m", `-Xmx${memory}`, "-Djava.net.preferIPv4Stack=true", "-jar", "Lavalink.jar"],
  {
    cwd: LAVALINK_DIR,
    env,
    stdio: "inherit",
  },
);

const forward = (signal) => {
  if (!child.killed) child.kill(signal);
};
process.on("SIGINT", () => forward("SIGINT"));
process.on("SIGTERM", () => forward("SIGTERM"));
process.on("exit", () => forward("SIGTERM"));

child.on("exit", (code, signal) => {
  if (signal) console.log(`Lavalink stopped (${signal}).`);
  process.exit(code ?? 0);
});
