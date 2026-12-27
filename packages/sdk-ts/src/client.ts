import {
  VeraApiError,
  VeraAuthenticationError,
  VeraMaxAttemptsError,
  VeraNetworkError,
  VeraNotFoundError,
  VeraTimeoutError,
  VeraValidationError,
} from "./errors.js";
import type { ApiErrorIssue } from "./errors.js";
import type {
  ChecksResponse,
  CorrectRequest,
  EvidenceResponse,
  FetchLike,
  HealthResponse,
  ListVerificationsParams,
  ListVerificationsResponse,
  ResubmitRequest,
  VeraClientConfig,
  VerificationRecord,
  VerifyRequest,
  VerifyResponse,
  WaitForVerdictOptions,
  WebhookVerificationOptions,
} from "./types.js";
import { verifyWebhookSignature } from "./webhook.js";

const DEFAULT_BASE_URL = "http://localhost:5173";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 250;
const TERMINAL_VERDICT_STATUSES = new Set(["VERIFIED", "FAILED", "PARTIAL", "UNVERIFIABLE"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}

function isTerminalRecord(record: VerificationRecord): boolean {
  if (record.verdict && TERMINAL_VERDICT_STATUSES.has(record.verdict.status)) {
    return true;
  }
  return record.status === "PASSED" || record.status === "FAILED" || record.status === "ERROR";
}

interface ErrorBodyShape {
  error?: string;
  message?: string;
  issues?: ApiErrorIssue[];
}

export class VeraClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly defaultHeaders: Record<string, string>;
  private readonly fetchImpl: FetchLike;

  constructor(config: VeraClientConfig = {}) {
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = Math.max(0, config.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.retryDelayMs = Math.max(0, config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
    this.defaultHeaders = { ...(config.headers ?? {}) };
    this.fetchImpl = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /**
   * Checks VeraOS server health and attached Stellar/Telegram service status.
   */
  public async health(): Promise<HealthResponse> {
    return this.request<HealthResponse>("GET", "/health");
  }

  /**
   * Submits a task and worker output to `POST /v1/verify` for independent verification.
   */
  public async verify(request: VerifyRequest): Promise<VerifyResponse> {
    if (!request?.task?.trim()) {
      throw new VeraValidationError("Field 'task' is required and cannot be blank.");
    }
    if (!request?.worker?.output?.trim()) {
      throw new VeraValidationError("Field 'worker.output' is required and cannot be blank.");
    }
    return this.request<VerifyResponse>("POST", "/v1/verify", request);
  }

  /**
   * Retrieves the full verification record and attempt history via `GET /v1/verify/:id`.
   */
  public async getStatus(verificationId: string): Promise<VerificationRecord> {
    const id = this.requireVerificationId(verificationId);
    return this.request<VerificationRecord>("GET", `/v1/verify/${encodeURIComponent(id)}`);
  }

  /**
   * Lists stored verification records with optional status and search filters.
   */
  public async listVerifications(
    params: ListVerificationsParams = {}
  ): Promise<ListVerificationsResponse> {
    const searchParams = new URLSearchParams();
    if (params.status) {
      searchParams.set("status", params.status);
    }
    if (params.search) {
      searchParams.set("search", params.search);
    }
    const query = searchParams.toString();
    const path = query ? `/v1/verify?${query}` : "/v1/verify";
    return this.request<ListVerificationsResponse>("GET", path);
  }

  /**
   * Retrieves raw evidence items for a verification via `GET /v1/verify/:id/evidence`.
   */
  public async getEvidence(verificationId: string): Promise<EvidenceResponse> {
    const id = this.requireVerificationId(verificationId);
    return this.request<EvidenceResponse>(
      "GET",
      `/v1/verify/${encodeURIComponent(id)}/evidence`
    );
  }

  /**
   * Retrieves deterministic checks for a verification via `GET /v1/verify/:id/checks`.
   */
  public async getChecks(verificationId: string): Promise<ChecksResponse> {
    const id = this.requireVerificationId(verificationId);
    return this.request<ChecksResponse>(
      "GET",
      `/v1/verify/${encodeURIComponent(id)}/checks`
    );
  }

  /**
   * Appends a remediation instruction to a verification via `POST /v1/verify/:id/correct`.
   */
  public async correct(
    verificationId: string,
    request: CorrectRequest
  ): Promise<VerificationRecord> {
    const id = this.requireVerificationId(verificationId);
    return this.request<VerificationRecord>(
      "POST",
      `/v1/verify/${encodeURIComponent(id)}/correct`,
      request
    );
  }

  /**
   * Resubmits corrected worker output or a supplemental transaction hash via
   * `POST /v1/verify/:id/resubmit`.
   */
  public async resubmit(
    verificationId: string,
    request: ResubmitRequest
  ): Promise<VerificationRecord> {
    const id = this.requireVerificationId(verificationId);
    return this.request<VerificationRecord>(
      "POST",
      `/v1/verify/${encodeURIComponent(id)}/resubmit`,
      request
    );
  }

  /**
   * Polls `getStatus(verificationId)` until the verification reaches a terminal verdict
   * (`VERIFIED`, `FAILED`, `PARTIAL`, or `UNVERIFIABLE`) or `timeoutMs` elapses.
   */
  public async waitForVerdict(
    verificationId: string,
    options: WaitForVerdictOptions = {}
  ): Promise<VerificationRecord> {
    const id = this.requireVerificationId(verificationId);
    const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? 500);
    const timeoutMs = Math.max(1, options.timeoutMs ?? 30_000);
    const deadline = Date.now() + timeoutMs;

    while (true) {
      const record = await this.getStatus(id);
      if (isTerminalRecord(record)) {
        return record;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new VeraTimeoutError(
          `Timed out waiting for terminal verdict on verification '${id}' after ${timeoutMs}ms.`
        );
      }
      await sleep(Math.min(pollIntervalMs, remaining));
    }
  }

  /**
   * Verifies an incoming VeraOS webhook signature using constant-time HMAC-SHA256.
   */
  public verifyWebhookSignature(
    payload: string | Buffer | Uint8Array,
    signatureHeader: string,
    secret: string,
    options?: WebhookVerificationOptions
  ): boolean {
    return verifyWebhookSignature(payload, signatureHeader, secret, options);
  }

  private requireVerificationId(verificationId: string): string {
    const trimmed = verificationId?.trim();
    if (!trimmed) {
      throw new VeraValidationError("Field 'verificationId' is required and cannot be blank.");
    }
    return trimmed;
  }

  private buildHeaders(hasBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...this.defaultHeaders,
    };
    if (hasBody) {
      headers["Content-Type"] = "application/json";
    }
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const hasBody = body !== undefined;
    const serializedBody = hasBody ? JSON.stringify(body) : undefined;

    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const response = await this.fetchImpl(url, {
          method,
          headers: this.buildHeaders(hasBody),
          body: serializedBody,
          signal: controller.signal,
        });

        clearTimeout(timer);

        const rawText = await response.text();
        let parsed: unknown = undefined;
        if (rawText) {
          try {
            parsed = JSON.parse(rawText);
          } catch {
            parsed = rawText;
          }
        }

        if (response.ok) {
          return parsed as T;
        }

        const apiError = this.mapHttpError(response.status, parsed);
        if (response.status >= 500 && attempt < this.maxRetries) {
          attempt += 1;
          await sleep(this.retryDelayMs * 2 ** (attempt - 1));
          continue;
        }
        throw apiError;
      } catch (err) {
        clearTimeout(timer);

        if (err instanceof VeraApiError) {
          throw err;
        }

        if (isAbortError(err)) {
          throw new VeraTimeoutError(
            `Request ${method} ${path} timed out after ${this.timeoutMs}ms.`,
            err
          );
        }

        if (attempt < this.maxRetries) {
          attempt += 1;
          await sleep(this.retryDelayMs * 2 ** (attempt - 1));
          continue;
        }

        const message = err instanceof Error ? err.message : String(err);
        throw new VeraNetworkError(`Network error calling ${method} ${path}: ${message}`, err);
      }
    }
  }

  private mapHttpError(status: number, body: unknown): VeraApiError {
    const payload = (typeof body === "object" && body !== null ? body : {}) as ErrorBodyShape;
    const errorTitle = typeof payload.error === "string" ? payload.error : "";
    const message =
      typeof payload.message === "string"
        ? payload.message
        : errorTitle || `VeraOS API request failed with status ${status}`;
    const issues = Array.isArray(payload.issues) ? payload.issues : undefined;

    if (status === 401 || status === 403) {
      return new VeraAuthenticationError(message, { statusCode: status, responseBody: body });
    }
    if (status === 404) {
      return new VeraNotFoundError(message, { responseBody: body });
    }
    if (status === 400 && errorTitle.toLowerCase().includes("max attempts")) {
      return new VeraMaxAttemptsError(message, { responseBody: body });
    }
    if (status === 400 || status === 422) {
      return new VeraValidationError(message, {
        statusCode: status,
        responseBody: body,
        issues,
      });
    }
    return new VeraApiError(message, {
      statusCode: status,
      responseBody: body,
      issues,
    });
  }
}
