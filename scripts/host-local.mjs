import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./java.mjs";

const LOG_DIR = path.join(ROOT, "data", "logs");
const LOG_FILE = path.join(LOG_DIR, "host.log");
fs.mkdirSync(LOG_DIR, { recursive: true });

function log(message) {
  const line = `${new Date().toISOString()} [host] ${message}\n`;
  try {
    fs.appendFileSync(LOG_FILE, line);
  } catch {
    // ignore log write failures
  }
}

function loadEnvFile() {
  const file = path.join(ROOT, ".env");
  if (!fs.existsSync(file)) return {};
  const env = {};
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, "");
  }
  return env;
}

const fileEnv = loadEnvFile();
const env = { ...process.env };
for (const [key, value] of Object.entries(fileEnv)) {
  if (!env[key] && value) env[key] = value;
}
if (!env.LAVALINK_PASSWORD) env.LAVALINK_PASSWORD = "youshallnotpass";
if (!env.YTDLP_PATH) env.YTDLP_PATH = path.join(ROOT, "scripts", "ytdlp.cmd");

const password = env.LAVALINK_PASSWORD;
let port = Number(env.LAVALINK_PORT) || 2333;
let stopping = false;
let lavalink = null;
let bot = null;

async function engineAnswers(candidate) {
  try {
    const response = await fetch(`http://127.0.0.1:${candidate}/version`, { headers: { Authorization: password } });
    return response.ok;
  } catch {
    return false;
  }
}

async function portIsTaken(candidate) {
  try {
    await fetch(`http://127.0.0.1:${candidate}/version`, { headers: { Authorization: password } });
    return true;
  } catch {
    return false;
  }
}

async function pickFreePort() {
  // Always start a fresh engine on a genuinely free port: an answering port may
  // belong to a stale engine with outdated env or config, so never reuse it.
  for (let candidate = port; candidate < port + 20; candidate += 1) {
    if (!(await portIsTaken(candidate))) return candidate;
  }
  return port;
}

function spawnLogged(name, args) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env, windowsHide: true });
  const pipe = (stream) => {
    stream.setEncoding("utf8");
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) {
          try {
            fs.appendFileSync(LOG_FILE, `${line}\n`);
          } catch {
            // ignore
          }
        }
      }
    });
  };
  pipe(child.stdout);
  pipe(child.stderr);
  child.on("exit", (code, signal) => log(`${name} exited code=${code ?? "null"} signal=${signal ?? "null"}`));
  child.on("error", (error) => log(`${name} failed to start: ${error.message}`));
  return child;
}

async function engineReady(timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (stopping) return false;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/version`, { headers: { Authorization: password } });
      if (response.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

function startEngine() {
  lavalink = spawnLogged("lavalink", [path.join(ROOT, "scripts", "start-lavalink.mjs")]);
  lavalink.on("exit", () => {
    lavalink = null;
    if (stopping) return;
    log("restarting lavalink in 3s");
    setTimeout(() => {
      if (!stopping) void startEngine();
    }, 3000);
  });
}

async function runBot() {
  let failures = 0;
  while (!stopping) {
    if (!env.DISCORD_TOKEN && !fileEnv.DISCORD_TOKEN) {
      log("DISCORD_TOKEN is empty in .env - put your bot token in the .env file, then restart Sada-e-Dil.");
      return;
    }
    const started = Date.now();
    bot = spawnLogged("bot", [path.join(ROOT, "dist", "index.js")]);
    const code = await new Promise((resolve) => bot.on("exit", (c) => resolve(c)));
    bot = null;
    if (stopping) return;
    failures = Date.now() - started < 15_000 ? failures + 1 : 0;
    const delay = Math.min(60_000, 3000 * 2 ** Math.min(failures, 4));
    log(`restarting bot in ${Math.round(delay / 1000)}s`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log(`received ${signal}, stopping children`);
  for (const child of [bot, lavalink]) {
    try {
      if (child) child.kill();
    } catch {
      // ignore
    }
  }
  setTimeout(() => process.exit(0), 1500);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

log("starting Sada-e-Dil (local host)");
if (!env.DISCORD_TOKEN && !fileEnv.DISCORD_TOKEN) {
  log("DISCORD_TOKEN is empty in .env - put your bot token in the .env file; Sada-e-Dil will start automatically within 5s.");
  process.exit(0);
}
port = await pickFreePort();
env.LAVALINK_PORT = String(port);
log(`music engine port ${port}`);
startEngine();
const ready = await engineReady();
if (ready) {
  log("music engine is up");
  await runBot();
} else {
  log("music engine did not come up within 90s; it will keep retrying in the background");
  await runBot();
}
