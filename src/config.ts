import path from "node:path";

const SEARCH_PLATFORMS = [
  "ytsearch",
  "ytmsearch",
  "scsearch",
  "spsearch",
  "amsearch",
  "dzsearch",
] as const;

export type SearchPlatform = (typeof SEARCH_PLATFORMS)[number];

export interface AppConfig {
  discord: {
    token: string;
    clientId?: string;
    devGuildId?: string;
    status?: string;
  };
  lavalink: {
    host: string;
    port: number;
    password: string;
    secure: boolean;
    nodeId: string;
    retryAmount: number;
    retryDelayMs: number;
  };
  defaultSearchPlatform: SearchPlatform;
  embedColor: number;
  dataDir: string;
  logLevel: "debug" | "info" | "warn" | "error" | "silent";
  leaveTimeoutMs: number;
  panelUpdateIntervalMs: number;
  voteSkipRatio: number;
  autoplayDefault: boolean;
  httpTimeoutMs: number;
  lrclibBaseUrl: string;
}

interface Reader {
  errors: string[];
  text(key: string, fallback?: string): string | undefined;
  integer(key: string, fallback: number, min: number, max: number): number;
  boolean(key: string, fallback: boolean): boolean;
  decimal(key: string, fallback: number, min: number, max: number): number;
}

function createReader(env: NodeJS.ProcessEnv): Reader {
  const errors: string[] = [];

  const raw = (key: string): string | undefined => {
    const value = env[key];
    if (value === undefined) return undefined;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  };

  return {
    errors,
    text(key, fallback) {
      return raw(key) ?? fallback;
    },
    integer(key, fallback, min, max) {
      const value = raw(key);
      if (value === undefined) return fallback;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
        errors.push(`${key} must be an integer between ${min} and ${max}`);
        return fallback;
      }
      return parsed;
    },
    boolean(key, fallback) {
      const value = raw(key);
      if (value === undefined) return fallback;
      const lowered = value.toLowerCase();
      if (["true", "1", "yes", "on"].includes(lowered)) return true;
      if (["false", "0", "no", "off"].includes(lowered)) return false;
      errors.push(`${key} must be true or false`);
      return fallback;
    },
    decimal(key, fallback, min, max) {
      const value = raw(key);
      if (value === undefined) return fallback;
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        errors.push(`${key} must be a number between ${min} and ${max}`);
        return fallback;
      }
      return parsed;
    },
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const reader = createReader(env);
  const token = reader.text("DISCORD_TOKEN");
  if (!token) reader.errors.push("DISCORD_TOKEN is required");

  const searchPlatformValue = reader.text("DEFAULT_SEARCH_PLATFORM", "ytmsearch") ?? "ytmsearch";
  if (!(SEARCH_PLATFORMS as readonly string[]).includes(searchPlatformValue)) {
    reader.errors.push(`DEFAULT_SEARCH_PLATFORM must be one of: ${SEARCH_PLATFORMS.join(", ")}`);
  }

  const logLevelValue = reader.text("LOG_LEVEL", "info")?.toLowerCase() ?? "info";
  if (!["debug", "info", "warn", "error", "silent"].includes(logLevelValue)) {
    reader.errors.push("LOG_LEVEL must be one of: debug, info, warn, error, silent");
  }

  const colorValue = reader.text("EMBED_COLOR", "#8b5cf6") ?? "#8b5cf6";
  let embedColor = 0x8b5cf6;
  if (!/^#?[0-9a-fA-F]{6}$/.test(colorValue)) {
    reader.errors.push("EMBED_COLOR must be a 6-digit hex color such as #8b5cf6");
  } else {
    embedColor = Number.parseInt(colorValue.replace("#", ""), 16);
  }

  const lrclibValue = reader.text("LRCLIB_BASE_URL", "https://lrclib.net/api") ?? "https://lrclib.net/api";
  try {
    new URL(lrclibValue);
  } catch {
    reader.errors.push("LRCLIB_BASE_URL must be a valid URL");
  }

  const dataDirValue = reader.text("DATA_DIR", "data") ?? "data";

  const config: AppConfig = {
    discord: {
      token: token ?? "",
      clientId: reader.text("DISCORD_CLIENT_ID"),
      devGuildId: reader.text("DISCORD_DEV_GUILD_ID"),
      status: reader.text("DISCORD_STATUS"),
    },
    lavalink: {
      host: reader.text("LAVALINK_HOST", "127.0.0.1") ?? "127.0.0.1",
      port: reader.integer("LAVALINK_PORT", 2333, 1, 65535),
      password: reader.text("LAVALINK_PASSWORD", "youshallnotpass") ?? "youshallnotpass",
      secure: reader.boolean("LAVALINK_SECURE", false),
      nodeId: reader.text("LAVALINK_NODE_ID", "main") ?? "main",
      retryAmount: reader.integer("LAVALINK_RETRY_AMOUNT", 20, 0, 1000),
      retryDelayMs: reader.integer("LAVALINK_RETRY_DELAY_MS", 5000, 250, 600_000),
    },
    defaultSearchPlatform: (SEARCH_PLATFORMS as readonly string[]).includes(searchPlatformValue)
      ? (searchPlatformValue as SearchPlatform)
      : "ytmsearch",
    embedColor,
    dataDir: path.resolve(process.cwd(), dataDirValue),
    logLevel: logLevelValue as AppConfig["logLevel"],
    leaveTimeoutMs: reader.integer("LEAVE_TIMEOUT_MS", 300_000, 0, 86_400_000),
    panelUpdateIntervalMs: reader.integer("PANEL_UPDATE_INTERVAL_MS", 10_000, 0, 600_000),
    voteSkipRatio: reader.decimal("VOTE_SKIP_RATIO", 0.5, 0, 1),
    autoplayDefault: reader.boolean("AUTOPLAY_DEFAULT", true),
    httpTimeoutMs: reader.integer("HTTP_TIMEOUT_MS", 15_000, 1000, 120_000),
    lrclibBaseUrl: lrclibValue.replace(/\/$/, ""),
  };

  if (reader.errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n${reader.errors.join("\n")}`);
  }
  return config;
}

let cached: AppConfig | undefined;

export function getConfig(): AppConfig {
  cached ??= loadConfig();
  return cached;
}

export function resetConfigCache(): void {
  cached = undefined;
}
