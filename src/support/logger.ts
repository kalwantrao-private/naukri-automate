// Tiny level-aware logger. Mirrors the team-hub-e2e logging contract so log output
// reads the same across both frameworks. Level is read once from LOG_LEVEL.
type LogLevel = "silent" | "error" | "warn" | "info" | "debug"

const LEVEL_ORDER: Record<LogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
}

function resolveConfiguredLevel(): LogLevel {
  const raw = process.env.LOG_LEVEL?.trim().toLowerCase()
  if (raw === "silent" || raw === "error" || raw === "warn" || raw === "info" || raw === "debug") {
    return raw
  }
  return "info"
}

const configuredLevel = resolveConfiguredLevel()
const shouldLog = (level: LogLevel) => LEVEL_ORDER[level] <= LEVEL_ORDER[configuredLevel]
const prefix = (marker: string, message: unknown): unknown =>
  typeof message === "string" ? `${marker} ${message}` : message

export const logger = {
  debug(message: unknown, ...args: unknown[]) {
    if (shouldLog("debug")) console.debug(message, ...args)
  },
  info(message: unknown, ...args: unknown[]) {
    if (shouldLog("info")) console.info(message, ...args)
  },
  ok(message: unknown, ...args: unknown[]) {
    if (shouldLog("info")) console.info(prefix("✅", message), ...args)
  },
  warn(message: unknown, ...args: unknown[]) {
    if (shouldLog("warn")) console.warn(message, ...args)
  },
  error(message: unknown, ...args: unknown[]) {
    if (shouldLog("error")) console.error(message, ...args)
  },
}

export type Logger = typeof logger