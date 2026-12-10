export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface CircuitBreakerOptions {
  /** Number of consecutive failures before opening the circuit (default: 5). */
  failureThreshold?: number;
  /** Cooldown duration in ms before transitioning from OPEN to HALF_OPEN (default: 30000). */
  resetTimeoutMs?: number;
  /** Optional per-call timeout in ms; if exceeded, counts as a failure. */
  callTimeoutMs?: number;
  /** Optional name for diagnostics. */
  name?: string;
  /** Optional clock provider for deterministic testing. */
  now?: () => number;
}

export class CircuitBreakerOpenError extends Error {
  readonly circuitName: string;
  readonly retryAfterMs: number;

  constructor(circuitName: string, retryAfterMs: number) {
    super(`Circuit breaker "${circuitName}" is OPEN; retry after ${retryAfterMs}ms`);
    this.name = "CircuitBreakerOpenError";
    this.circuitName = circuitName;
    this.retryAfterMs = retryAfterMs;
  }
}

export class CircuitBreakerTimeoutError extends Error {
  readonly circuitName: string;
  readonly timeoutMs: number;

  constructor(circuitName: string, timeoutMs: number) {
    super(`Circuit breaker "${circuitName}" timed out after ${timeoutMs}ms`);
    this.name = "CircuitBreakerTimeoutError";
    this.circuitName = circuitName;
    this.timeoutMs = timeoutMs;
  }
}

export class CircuitBreaker {
  private readonly name: string;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly callTimeoutMs?: number;
  private readonly now: () => number;

  private state: CircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt: number | null = null;

  constructor(options: CircuitBreakerOptions = {}) {
    this.name = options.name || "default";
    this.failureThreshold = Math.max(1, options.failureThreshold ?? 5);
    this.resetTimeoutMs = Math.max(0, options.resetTimeoutMs ?? 30_000);
    this.callTimeoutMs = options.callTimeoutMs;
    this.now = options.now ?? (() => Date.now());
  }

  getState(): CircuitState {
    if (this.state === "OPEN" && this.openedAt !== null) {
      if (this.now() - this.openedAt >= this.resetTimeoutMs) {
        this.state = "HALF_OPEN";
      }
    }
    return this.state;
  }

  getFailureCount(): number {
    return this.consecutiveFailures;
  }

  isOpen(): boolean {
    return this.getState() === "OPEN";
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openedAt = null;
    this.state = "CLOSED";
  }

  recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.state === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAt = this.now();
    }
  }

  reset(): void {
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.openedAt = null;
  }

  async execute<T>(fn: () => Promise<T>, fallback?: () => T | Promise<T>): Promise<T> {
    const currentState = this.getState();
    if (currentState === "OPEN") {
      const elapsed = this.openedAt !== null ? this.now() - this.openedAt : 0;
      const retryAfter = Math.max(0, this.resetTimeoutMs - elapsed);
      if (fallback) {
        return fallback();
      }
      throw new CircuitBreakerOpenError(this.name, retryAfter);
    }

    try {
      const result = await this.runWithOptionalTimeout(fn);
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure();
      if (fallback) {
        return fallback();
      }
      throw err;
    }
  }

  private async runWithOptionalTimeout<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.callTimeoutMs || this.callTimeoutMs <= 0) {
      return fn();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        fn(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new CircuitBreakerTimeoutError(this.name, this.callTimeoutMs!));
          }, this.callTimeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
