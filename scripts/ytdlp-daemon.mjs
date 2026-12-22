// Local daemon that runs yt-dlp through persistent Python workers and serves
// the -J lookup cache to Lavalink's LavaSrc plugin (via scripts/ytdlp-run.mjs).
//
// Started detached by the bot and by the wrapper itself; a second instance
// exits right away. Listens on 127.0.0.1 with an OS-assigned port recorded in
// .cache/ytdlp-daemon.json. Wire protocol is newline-delimited JSON:
//   client -> {"type":"run","args":[...]}          <- {"type":"result","code":..,"out":..,"err":..}
//   worker -> {"type":"worker","id":..}            <- {"type":"job","id":..,"args":[...]}
//   worker -> {"type":"done","id":..,"code":..,"out":..,"err":..}
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CACHE_DIR,
  DAEMON_INFO_FILE,
  PROTOCOL_VERSION,
  REFRESH_FLAG,
  ROOT,
  TTL_MS,
  afterLoad,
  cachePaths,
  effectiveArgs,
  findPython,
  isPlaybackArgs,
  keyOf,
  parseJsonObject,
  readDaemonInfo,
  readFresh,
  resolveYtDlp,
  runDirect,
  sleep,
  speculativePlaybackTargets,
  writeCache,
  zipappPath,
} from "./ytdlp-core.mjs";

const WORKER_SCRIPT = path.join(ROOT, "scripts", "ytdlp-worker.py");
const LOG_FILE = path.join(ROOT, "data", "logs", "ytdlp-daemon.log");
const LOG_MAX_BYTES = 2 * 1024 * 1024;
const WORKER_COUNT = Math.max(1, Math.min(6, Number(process.env.YTDLP_WORKERS ?? 3)));
const JOB_TIMEOUT_MS = 150_000;
const WARM_TTL_MS = 5 * 60 * 1000;

export function log(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    try {
      if (fs.statSync(LOG_FILE).size > LOG_MAX_BYTES) fs.truncateSync(LOG_FILE, 0);
    } catch {
      // no log yet
    }
    fs.appendFileSync(LOG_FILE, line);
  } catch {
    // logging is best effort
  }
  if (process.env.YTDLP_DAEMON_STDIO === "1") process.stdout.write(line);
}

function canUsePythonWorkers() {
  return Boolean(findPython()) && fs.existsSync(zipappPath()) && fs.existsSync(WORKER_SCRIPT);
}

const workers = [];
const jobQueue = [];
const inflight = new Map();
const warmed = new Map();
let jobSeq = 1;
let serverPort = 0;
let shuttingDown = false;

function spawnWorker() {
  const python = findPython();
  if (!python) return;
  const id = `w${workers.length}-${crypto.randomBytes(3).toString("hex")}`;
  const entry = { id, proc: null, socket: null, busyJob: null, readyAt: 0 };
  const proc = spawn(python, [WORKER_SCRIPT, zipappPath(), "127.0.0.1", String(serverPort)], {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
    env: { ...process.env, YTDLP_WORKER_ID: id, PYTHONUNBUFFERED: "1" },
  });
  entry.proc = proc;
  let errTail = "";
  proc.stderr.on("data", (chunk) => {
    errTail = (errTail + chunk.toString("utf8")).slice(-2000);
  });
  proc.on("error", (error) => log(`worker ${id} failed to start: ${error.message}`));
  proc.on("exit", (code, signal) => {
    const index = workers.findIndex((w) => w.id === id);
    if (index >= 0) workers.splice(index, 1);
    if (entry.busyJob) {
      const job = entry.busyJob;
      entry.busyJob = null;
      clearTimeout(job.timer);
      if (job.attempt < 1) retryJob(job);
      else job.resolve({ code: 1, out: "", err: `yt-dlp worker exited (${code ?? signal ?? "?"}): ${errTail.slice(-300)}` });
    }
    if (shuttingDown) return;
    if (errTail.trim()) log(`worker ${id} exited (${code ?? signal}): ${errTail.trim().slice(-500)}`);
    else if (entry.readyAt === 0) log(`worker ${id} exited before it was ready (${code ?? signal})`);
    if (jobQueue.length > 0 && workers.length < WORKER_COUNT) {
      setTimeout(() => {
        if (!shuttingDown && jobQueue.length > 0 && workers.length < WORKER_COUNT) spawnWorker();
      }, 300);
    }
  });
  workers.push(entry);
}

function retryJob(job) {
  job.attempt += 1;
  job.worker = null;
  jobQueue.unshift(job);
  if (workers.length < WORKER_COUNT) spawnWorker();
  pump();
}

function runOnWorker(args) {
  return new Promise((resolve) => {
    jobQueue.push({ id: jobSeq++, args, resolve, attempt: 0, worker: null, timer: null });
    ensureWorkers();
    pump();
  });
}

function ensureWorkers() {
  if (!canUsePythonWorkers()) return;
  for (let i = workers.length; i < WORKER_COUNT; i += 1) spawnWorker();
}

function pump() {
  while (jobQueue.length > 0) {
    const worker = workers.find((w) => w.socket && !w.busyJob);
    if (!worker) break;
    const job = jobQueue.shift();
    worker.busyJob = job;
    job.worker = worker;
    job.timer = setTimeout(() => {
      if (worker.busyJob !== job) return;
      worker.busyJob = null;
      job.timer = null;
      log(`job ${job.id} timed out after ${JOB_TIMEOUT_MS}ms; restarting worker ${worker.id}`);
      try {
        worker.socket?.destroy();
      } catch {
        // ignore
      }
      try {
        worker.proc?.kill();
      } catch {
        // ignore
      }
      if (job.attempt < 1) retryJob(job);
      else job.resolve({ code: 1, out: "", err: "yt-dlp timed out" });
    }, JOB_TIMEOUT_MS);
    try {
      worker.socket.write(JSON.stringify({ type: "job", id: job.id, args: job.args }) + "\n");
    } catch {
      worker.busyJob = null;
      clearTimeout(job.timer);
      jobQueue.unshift(job);
      break;
    }
  }
  if (jobQueue.length > 0 && workers.length < WORKER_COUNT) ensureWorkers();
}

async function runRaw(args) {
  const eff = effectiveArgs(args);
  if (canUsePythonWorkers()) {
    const res = await runOnWorker(eff);
    return { code: res.code, out: res.out, err: res.err };
  }
  const res = await runDirect(args);
  return { code: res.code, out: res.out.toString("utf8"), err: res.err ?? "" };
}

function scheduleWarm(playbackArgs) {
  const args = [...playbackArgs, REFRESH_FLAG];
  const key = keyOf(playbackArgs);
  const now = Date.now();
  if (warmed.size > 300) {
    for (const [k, t] of warmed) if (now - t > WARM_TTL_MS) warmed.delete(k);
  }
  if (now - (warmed.get(key) ?? 0) < WARM_TTL_MS) return;
  warmed.set(key, now);
  void runJob(args).catch(() => undefined);
}

// googlevideo hands out a dud stream URL for roughly one lookup in four: it
// answers 403 to lavaplayer's open-ended `Range: bytes=0-` request. Probe the
// URL the same way before accepting a playback lookup, re-running it on 403.
const MAX_URL_ATTEMPTS = 4;
const URL_PROBE_TIMEOUT_MS = 5000;

async function playbackUrlUsable(out) {
  const json = parseJsonObject(Buffer.from(out, "utf8"));
  const url = typeof json?.url === "string" ? json.url : null;
  if (!url || !/^https?:\/\//i.test(url)) return true;
  try {
    const response = await fetch(url, {
      headers: { Range: "bytes=0-" },
      signal: AbortSignal.timeout(URL_PROBE_TIMEOUT_MS),
    });
    const status = response.status;
    await response.body?.cancel().catch(() => undefined);
    if (status >= 200 && status < 300) return true;
    log(`playback url answered ${status}; retrying lookup`);
    return false;
  } catch (error) {
    // Could not probe from here (timeout/network); let the player decide.
    log(`playback url probe failed: ${error?.message ?? error}`);
    return true;
  }
}

async function runJob(rawArgs) {
  const refresh = rawArgs.includes(REFRESH_FLAG);
  const args = rawArgs.filter((arg) => arg !== REFRESH_FLAG).map(String);
  if (!args.includes("-J")) return runRaw(args);
  const key = keyOf(args);
  const { file } = cachePaths(key);
  const hit = refresh ? null : readFresh(file);
  if (hit) return { code: 0, out: hit.toString("utf8"), err: "" };
  const pending = inflight.get(key);
  if (pending) return pending;

  const promise = (async () => {
    const started = Date.now();
    let res = await runRaw(args);
    if (isPlaybackArgs(args)) {
      for (let attempt = 1; attempt < MAX_URL_ATTEMPTS && res.code === 0 && res.out; attempt += 1) {
        if (await playbackUrlUsable(res.out)) break;
        res = await runRaw(args);
      }
    }
    if (res.code === 0 && res.out) {
      const buffer = Buffer.from(res.out, "utf8");
      const json = parseJsonObject(buffer);
      if (json) {
        writeCache(file, buffer);
        if (!isPlaybackArgs(args)) {
          try {
            for (const playbackArgs of afterLoad(args, json)) scheduleWarm(playbackArgs);
          } catch (error) {
            log(`afterLoad failed: ${error?.message ?? error}`);
          }
        }
        log(`lookup ${json.id ?? json.title ?? "?"} ${Date.now() - started}ms`);
      }
    } else {
      log(`lookup failed code=${res.code} ${Date.now() - started}ms: ${(res.err ?? "").split("\n").find((l) => l.trim()) ?? ""}`.slice(0, 300));
    }
    return res;
  })().finally(() => inflight.delete(key));
  inflight.set(key, promise);
  if (!isPlaybackArgs(args)) {
    try {
      for (const playbackArgs of speculativePlaybackTargets(args)) scheduleWarm(playbackArgs);
    } catch (error) {
      log(`speculative warm failed: ${error?.message ?? error}`);
    }
  }
  return promise;
}

function attachWorker(socket, msg) {
  let entry = workers.find((w) => w.id === msg.id);
  if (!entry) {
    entry = { id: msg.id, proc: null, socket: null, busyJob: null };
    workers.push(entry);
  }
  entry.socket = socket;
  entry.readyAt = Date.now();
  log(`worker ${entry.id} ready (${workers.filter((w) => w.socket).length}/${WORKER_COUNT})`);
  pump();
}

function workerDone(socket, msg) {
  const entry = workers.find((w) => w.socket === socket);
  if (!entry) return;
  const job = entry.busyJob;
  entry.busyJob = null;
  if (!job || job.id !== msg.id) return;
  clearTimeout(job.timer);
  job.resolve({ code: msg.code ?? 1, out: msg.out ?? "", err: msg.err ?? "" });
  pump();
}

function handleConnection(socket) {
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("error", () => undefined);
  socket.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.type === "worker") attachWorker(socket, msg);
      else if (msg.type === "done") workerDone(socket, msg);
      else if (msg.type === "ping") socket.end(JSON.stringify({ type: "pong" }) + "\n");
      else if (msg.type === "run") {
        runJob(Array.isArray(msg.args) ? msg.args : [])
          .then((res) => {
            socket.end(JSON.stringify({ type: "result", id: msg.id, code: res.code, out: res.out, err: res.err }) + "\n");
          })
          .catch((error) => {
            socket.end(
              JSON.stringify({ type: "result", id: msg.id, code: 1, out: "", err: String(error?.message ?? error) }) + "\n",
            );
          });
      }
    }
  });
}

async function daemonAlive(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(600, () => done(false));
    socket.once("connect", () => socket.write(JSON.stringify({ type: "ping" }) + "\n"));
    socket.once("data", () => done(true));
    socket.once("error", () => done(false));
  });
}

function cleanup() {
  shuttingDown = true;
  try {
    const info = readDaemonInfo();
    if (info?.pid === process.pid) fs.rmSync(DAEMON_INFO_FILE, { force: true });
  } catch {
    // ignore
  }
  for (const worker of workers) {
    try {
      worker.socket?.destroy();
    } catch {
      // ignore
    }
    try {
      worker.proc?.kill();
    } catch {
      // ignore
    }
  }
}

async function main() {
  const existing = readDaemonInfo();
  if (existing && (await daemonAlive(existing.port))) {
    // Another daemon is already serving this checkout.
    process.exit(0);
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const server = net.createServer(handleConnection);
  server.on("error", (error) => {
    log(`server error: ${error.message}`);
    process.exit(1);
  });
  server.listen(0, "127.0.0.1", () => {
    serverPort = server.address().port;
    const info = { pid: process.pid, port: serverPort, version: PROTOCOL_VERSION, startedAt: new Date().toISOString() };
    fs.writeFileSync(DAEMON_INFO_FILE, JSON.stringify(info));
    log(`daemon listening on 127.0.0.1:${serverPort} pid=${process.pid} workers=${WORKER_COUNT} python=${canUsePythonWorkers()}`);
    if (canUsePythonWorkers()) ensureWorkers();
  });

  process.once("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
  process.on("exit", cleanup);
  process.on("uncaughtException", (error) => log(`uncaught: ${error?.stack ?? error}`));
  process.on("unhandledRejection", (reason) => log(`unhandled: ${reason?.stack ?? reason}`));
}

// Kept for callers (wrapper) that want to wait for a freshly started daemon.
export async function waitForDaemon(timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = readDaemonInfo();
    if (info && (await daemonAlive(info.port))) return info;
    await sleep(100);
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  void main();
}
