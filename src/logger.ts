/**
 * 统一日志接口与默认实现。
 */

import type { Logger, LogLevel } from "./types.js";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  trace: 0,
  debug: 1,
  info: 2,
  warn: 3,
  error: 4,
  silent: 5,
};

/** 基于 console 的简单日志实现。 */
export class ConsoleLogger implements Logger {
  constructor(private readonly level: LogLevel = "info") {}

  private enabled(level: LogLevel): boolean {
    return LEVEL_WEIGHT[level] >= LEVEL_WEIGHT[this.level];
  }

  info(msg: string, meta?: Record<string, unknown>): void {
    if (this.enabled("info")) console.log(formatLine("INFO", msg, meta));
  }

  error(msg: string, meta?: Record<string, unknown>): void {
    if (this.enabled("error")) console.error(formatLine("ERROR", msg, meta));
  }

  warn(msg: string, meta?: Record<string, unknown>): void {
    if (this.enabled("warn")) console.warn(formatLine("WARN", msg, meta));
  }

  debug(msg: string, meta?: Record<string, unknown>): void {
    if (this.enabled("debug")) console.debug(formatLine("DEBUG", msg, meta));
  }

  trace(msg: string, meta?: Record<string, unknown>): void {
    if (this.enabled("trace")) console.debug(formatLine("TRACE", msg, meta));
  }
}

function formatLine(level: string, msg: string, meta?: Record<string, unknown>): string {
  const suffix = meta && Object.keys(meta).length > 0 ? ` ${safeStringify(meta)}` : "";
  return `[ska-bot] [${level}] ${msg}${suffix}`;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 无输出日志，默认使用，避免污染宿主应用日志。 */
export const noopLogger: Logger = {
  info: () => {},
  error: () => {},
  warn: () => {},
  debug: () => {},
};

/** 根据 level 字符串构造日志器；传入自定义 logger 时原样返回。 */
export function resolveLogger(
  logger?: Logger | LogLevel | false,
): Logger {
  if (logger === false) return noopLogger;
  if (!logger) return noopLogger;
  if (typeof logger === "string") return logger === "silent" ? noopLogger : new ConsoleLogger(logger);
  return logger;
}
