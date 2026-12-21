import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";

function probe(candidate) {
  try {
    const result = spawnSync(candidate, ["-version"], { encoding: "utf8", windowsHide: true });
    if (result.error || result.status !== 0) return null;
    const output = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
    const match = /version "(\d+)(?:\.(\d+))?/.exec(output);
    if (!match) return null;
    const first = Number(match[1]);
    const second = Number(match[2] ?? 0);
    const major = first === 1 ? second : first;
    const versionLine = output.split(/\r?\n/).find((line) => line.includes("version")) ?? output.trim();
    return { path: candidate, major, version: versionLine.trim() };
  } catch {
    return null;
  }
}

function bundledCandidates() {
  const toolsDir = path.join(ROOT, ".tools");
  if (!fs.existsSync(toolsDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(toolsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const bin = path.join(toolsDir, entry.name, "bin", isWindows ? "java.exe" : "java");
    if (fs.existsSync(bin)) results.push(bin);
    // Some JDK archives nest a single top-level directory (e.g. .tools/jre21/jdk-21.../bin/java).
    const nestedRoot = path.join(toolsDir, entry.name);
    for (const nested of fs.readdirSync(nestedRoot, { withFileTypes: true })) {
      if (!nested.isDirectory()) continue;
      const nestedBin = path.join(nestedRoot, nested.name, "bin", isWindows ? "java.exe" : "java");
      if (fs.existsSync(nestedBin)) results.push(nestedBin);
    }
  }
  return results;
}

export function findJava({ minMajor = 17 } = {}) {
  const candidates = [];
  if (process.env.LAVALINK_JAVA) candidates.push(process.env.LAVALINK_JAVA);
  if (process.env.JAVA_HOME) {
    candidates.push(path.join(process.env.JAVA_HOME, "bin", isWindows ? "java.exe" : "java"));
  }
  candidates.push(...bundledCandidates());
  candidates.push(isWindows ? "java.exe" : "java");

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    const probed = probe(candidate);
    if (probed && probed.major >= minMajor) return probed;
  }
  return null;
}
