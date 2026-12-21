export function parseDuration(input: string | number): number | null {
  if (typeof input === "number") {
    return Number.isFinite(input) && input >= 0 ? Math.round(input * 1000) : null;
  }
  const raw = input.trim().toLowerCase();
  if (!raw) return null;

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return Math.round(Number.parseFloat(raw) * 1000);
  }

  if (/^\d+(?::\d{1,2}){1,2}(?:\.\d+)?$/.test(raw)) {
    const parts = raw.split(":").map(Number);
    const seconds = parts.pop() ?? 0;
    const minutes = parts.pop() ?? 0;
    const hours = parts.pop() ?? 0;
    if (seconds >= 60 || minutes >= 60) return null;
    return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000);
  }

  const unitPattern = /(\d+(?:\.\d+)?)\s*(ms|h|m|s)/g;
  let totalMs = 0;
  let matchedLength = 0;
  for (const match of raw.matchAll(unitPattern)) {
    const amount = Number.parseFloat(match[1] ?? "");
    const unit = match[2];
    if (!Number.isFinite(amount)) return null;
    if (unit === "h") totalMs += amount * 3_600_000;
    else if (unit === "m") totalMs += amount * 60_000;
    else if (unit === "s") totalMs += amount * 1000;
    else totalMs += amount;
    matchedLength += match[0].length;
  }
  const compactLength = raw.replace(/\s+/g, "").length;
  const compactMatched = raw.replace(/\s+/g, "");
  if (matchedLength === 0 || compactMatched.length !== compactLength) return null;
  // Every non-space character must belong to a parsed unit expression.
  if (compactMatched.replace(unitPattern, "").length !== 0) return null;
  return Math.round(totalMs);
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function formatLongDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 && days === 0) parts.push(`${seconds}s`);
  return parts.join(" ") || "0s";
}

export function progressBar(positionMs: number, durationMs: number, size = 20): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return "🔴 LIVE";
  const width = Math.max(2, Math.floor(size));
  const ratio = Math.min(1, Math.max(0, positionMs / durationMs));
  const knob = Math.round(ratio * (width - 1));
  return "▬".repeat(knob) + "🔘" + "▬".repeat(width - 1 - knob);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
