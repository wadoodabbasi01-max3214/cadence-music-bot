// yt-dlp entry point used by Lavalink's LavaSrc plugin and the bot's prefetch
// warm-ups. Forwards the call to the local daemon (scripts/ytdlp-daemon.mjs),
// which runs yt-dlp in persistent Python workers and keeps the -J lookup
// cache, and falls back to running yt-dlp directly if the daemon is missing.
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, readDaemonInfo, runDirect, sleep } from "./ytdlp-core.mjs";

const DAEMON_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "ytdlp-daemon.mjs");
const CONNECT_TIMEOUT_MS = 400;
const RESULT_TIMEOUT_MS = 175_000;
const DAEMON_START_WAIT_MS = 2500;
const args = process.argv.slice(2);

function callDaemon(port) {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    let timer = null;
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(value);
    };
    timer = setTimeout(() => done(undefined), CONNECT_TIMEOUT_MS);
    socket.once("connect", () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => done(undefined), RESULT_TIMEOUT_MS);
      socket.write(JSON.stringify({ type: "run", id: 1, args }) + "\n");
    });
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const index = buffer.indexOf("\n");
      if (index < 0) return;
      try {
        const msg = JSON.parse(buffer.slice(0, index));
        done(msg && msg.type === "result" ? msg : undefined);
      } catch {
        done(undefined);
      }
    });
    socket.once("error", () => done(undefined));
    socket.once("close", () => done(undefined));
  });
}

function startDaemon() {
  try {
    const child = spawn(process.execPath, [DAEMON_SCRIPT], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      cwd: ROOT,
      env: { ...process.env },
    });
    child.unref();
  } catch {
    // fall back to running yt-dlp directly
  }
}

async function throughDaemon() {
  if (process.env.YTDLP_NO_DAEMON === "1") return undefined;
  const info = readDaemonInfo();
  if (info) {
    const res = await callDaemon(info.port);
    if (res) return res;
  }
  startDaemon();
  const deadline = Date.now() + DAEMON_START_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(100);
    const fresh = readDaemonInfo();
    if (!fresh) continue;
    const res = await callDaemon(fresh.port);
    if (res) return res;
  }
  return undefined;
}

async function main() {
  const res = await throughDaemon();
  if (res) {
    if (res.out) process.stdout.write(res.out);
    if (res.err) process.stderr.write(res.err);
    process.exitCode = res.code ?? 1;
    return;
  }
  const inherit = !args.includes("-J");
  const out = await runDirect(args, { inherit });
  if (!inherit) {
    if (out.out?.length) process.stdout.write(out.out);
    if (out.err) process.stderr.write(out.err);
  }
  process.exitCode = out.code ?? 1;
}

void main();
