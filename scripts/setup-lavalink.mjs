import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ROOT } from "./java.mjs";

export const VERSIONS = {
  lavalink: "4.3.0",
  youtubePlugin: "1.18.2",
  lavasrc: "4.8.3",
  ytDlp: "latest",
};

const LAVALINK_DIR = path.join(ROOT, "lavalink");
const TOOLS_BIN = path.join(ROOT, ".tools", "bin");
const isWindows = process.platform === "win32";

function ytDlpAssetName() {
  const arch = process.arch;
  if (process.platform === "win32") {
    if (arch === "arm64") return "yt-dlp_arm64.exe";
    if (arch === "ia32") return "yt-dlp_x86.exe";
    return "yt-dlp.exe";
  }
  if (process.platform === "darwin") return arch === "arm64" ? "yt-dlp_macos" : "yt-dlp_macos";
  if (arch === "arm64") return "yt-dlp_linux_aarch64";
  if (arch === "arm") return "yt-dlp_linux_armv7l";
  return "yt-dlp_linux";
}

async function download(url, destination, { minBytes = 1024 } = {}) {
  const relative = path.relative(ROOT, destination);
  if (fs.existsSync(destination) && fs.statSync(destination).size >= minBytes) {
    console.log(`  ok      ${relative} (already present)`);
    return;
  }
  console.log(`  fetch   ${relative}`);
  const response = await fetch(url, { redirect: "follow", headers: { "user-agent": "cadence-setup" } });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temp = `${destination}.download`;
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temp));
  const size = fs.statSync(temp).size;
  if (size < minBytes) {
    fs.rmSync(temp, { force: true });
    throw new Error(`Downloaded file is unexpectedly small (${size} bytes): ${url}`);
  }
  fs.renameSync(temp, destination);
  console.log(`  saved   ${relative} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}

async function resolveYtDlpRelease() {
  const response = await fetch("https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest", {
    headers: { "user-agent": "cadence-setup" },
  });
  if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status}`);
  const release = await response.json();
  const assetName = ytDlpAssetName();
  const asset = release.assets?.find((item) => item.name === assetName);
  if (!asset) throw new Error(`yt-dlp asset ${assetName} not found in release ${release.tag_name}`);
  return { tag: release.tag_name, url: asset.browser_download_url, name: assetName };
}

async function main() {
  console.log("Installing Lavalink and plugins into ./lavalink ...");
  fs.mkdirSync(path.join(LAVALINK_DIR, "plugins"), { recursive: true });

  const files = [
    {
      url: `https://github.com/lavalink-devs/Lavalink/releases/download/${VERSIONS.lavalink}/Lavalink.jar`,
      dest: path.join(LAVALINK_DIR, "Lavalink.jar"),
      minBytes: 1_000_000,
    },
    {
      url: `https://github.com/lavalink-devs/youtube-source/releases/download/${VERSIONS.youtubePlugin}/youtube-plugin-${VERSIONS.youtubePlugin}.jar`,
      dest: path.join(LAVALINK_DIR, "plugins", `youtube-plugin-${VERSIONS.youtubePlugin}.jar`),
      minBytes: 100_000,
    },
    {
      url: `https://github.com/topi314/LavaSrc/releases/download/${VERSIONS.lavasrc}/lavasrc-plugin-${VERSIONS.lavasrc}.jar`,
      dest: path.join(LAVALINK_DIR, "plugins", `lavasrc-plugin-${VERSIONS.lavasrc}.jar`),
      minBytes: 100_000,
    },
  ];

  for (const file of files) {
    await download(file.url, file.dest, { minBytes: file.minBytes });
  }

  // Remove stale plugin versions so Lavalink never loads two copies of the same plugin.
  const expected = new Set(files.filter((file) => file.dest.includes(`${path.sep}plugins${path.sep}`)).map((file) => path.basename(file.dest)));
  for (const name of fs.readdirSync(path.join(LAVALINK_DIR, "plugins"))) {
    if (name.endsWith(".jar") && !expected.has(name)) {
      fs.rmSync(path.join(LAVALINK_DIR, "plugins", name), { force: true });
      console.log(`  removed stale plugin ${name}`);
    }
  }

  try {
    const release = await resolveYtDlpRelease();
    const destination = path.join(TOOLS_BIN, isWindows ? "yt-dlp.exe" : "yt-dlp");
    console.log(`Installing yt-dlp (${release.tag}) for extra sites ...`);
    await download(release.url, destination, { minBytes: 1_000_000 });
    if (!isWindows) fs.chmodSync(destination, 0o755);
  } catch (error) {
    console.warn(`  warn    yt-dlp was not installed: ${error instanceof Error ? error.message : String(error)}`);
    console.warn("          YouTube, Spotify, Apple Music, Deezer and SoundCloud still work; install yt-dlp later for extra sites.");
  }

  console.log("");
  console.log("Lavalink is ready. Next:");
  console.log("  1. Copy .env.example to .env and add your DISCORD_TOKEN.");
  console.log("  2. Run: npm run lavalink:start");
  console.log("  3. In another terminal run: npm run dev");
  console.log("  (Or skip local Java entirely and run: docker compose up -d --build)");
}

main().catch((error) => {
  console.error(`Setup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
