type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const priorities: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

let threshold: number = priorities.info;

export function setLogLevel(level: LogLevel): void {
  threshold = priorities[level] ?? priorities.info;
}

function write(level: Exclude<LogLevel, "silent">, scope: string, message: string, extra: unknown[]): void {
  if (priorities[level] < threshold) return;
  const timestamp = new Date().toISOString();
  const line = `${timestamp} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}`;
  const sink = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  if (extra.length > 0) sink(line, ...extra);
  else sink(line);
}

export interface Logger {
  debug(message: string, ...extra: unknown[]): void;
  info(message: string, ...extra: unknown[]): void;
  warn(message: string, ...extra: unknown[]): void;
  error(message: string, ...extra: unknown[]): void;
  child(scope: string): Logger;
}

export function createLogger(scope: string): Logger {
  return {
    debug: (message, ...extra) => write("debug", scope, message, extra),
    info: (message, ...extra) => write("info", scope, message, extra),
    warn: (message, ...extra) => write("warn", scope, message, extra),
    error: (message, ...extra) => write("error", scope, message, extra),
    child: (childScope) => createLogger(`${scope}:${childScope}`),
  };
}

export const logger = createLogger("sada-e-dil");
