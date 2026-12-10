import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogContext {
  requestId?: string;
  verificationId?: string;
  [key: string]: unknown;
}

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  requestId?: string;
  verificationId?: string;
  [key: string]: unknown;
}

export type LogSink = (line: string, entry: StructuredLogEntry) => void;

const requestContextStorage = new AsyncLocalStorage<LogContext>();

export function createRequestId(): string {
  return `req_${crypto.randomUUID()}`;
}

export function getRequestContext(): LogContext | undefined {
  return requestContextStorage.getStore();
}

export function runWithRequestContext<T>(ctx: LogContext, fn: () => T): T {
  const parent = requestContextStorage.getStore();
  return requestContextStorage.run({ ...parent, ...ctx }, fn);
}

const defaultSink: LogSink = (line, entry) => {
  if (entry.level === "error") {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
};

export class StructuredLogger {
  private readonly baseContext: LogContext;
  private sink: LogSink;

  constructor(baseContext: LogContext = {}, sink: LogSink = defaultSink) {
    this.baseContext = baseContext;
    this.sink = sink;
  }

  setSink(sink: LogSink): void {
    this.sink = sink;
  }

  resetSink(): void {
    this.sink = defaultSink;
  }

  child(context: LogContext): StructuredLogger {
    return new StructuredLogger({ ...this.baseContext, ...context }, this.sink);
  }

  log(level: LogLevel, message: string, meta: LogContext = {}): StructuredLogEntry {
    const asyncCtx = requestContextStorage.getStore() || {};
    const merged: LogContext = {
      ...this.baseContext,
      ...asyncCtx,
      ...meta,
    };

    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...merged,
    };

    const line = JSON.stringify(entry);
    this.sink(line, entry);
    return entry;
  }

  debug(message: string, meta?: LogContext): StructuredLogEntry {
    return this.log("debug", message, meta);
  }

  info(message: string, meta?: LogContext): StructuredLogEntry {
    return this.log("info", message, meta);
  }

  warn(message: string, meta?: LogContext): StructuredLogEntry {
    return this.log("warn", message, meta);
  }

  error(message: string, meta?: LogContext): StructuredLogEntry {
    return this.log("error", message, meta);
  }
}

export const logger = new StructuredLogger();
