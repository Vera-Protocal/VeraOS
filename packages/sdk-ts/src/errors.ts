export interface ApiErrorIssue {
  path?: Array<string | number>;
  message: string;
  code?: string;
}

export class VeraError extends Error {
  public readonly code: string;
  public readonly statusCode?: number;
  public readonly details?: unknown;

  constructor(
    message: string,
    options: {
      code?: string;
      statusCode?: number;
      details?: unknown;
      cause?: unknown;
    } = {}
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code ?? "VERA_ERROR";
    this.statusCode = options.statusCode;
    this.details = options.details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class VeraApiError extends VeraError {
  public readonly responseBody?: unknown;
  public readonly issues?: ApiErrorIssue[];

  constructor(
    message: string,
    options: {
      statusCode: number;
      code?: string;
      responseBody?: unknown;
      issues?: ApiErrorIssue[];
    }
  ) {
    super(message, {
      code: options.code ?? `HTTP_${options.statusCode}`,
      statusCode: options.statusCode,
      details: options.responseBody,
    });
    this.responseBody = options.responseBody;
    this.issues = options.issues;
  }
}

export class VeraValidationError extends VeraApiError {
  constructor(
    message: string,
    options: {
      statusCode?: number;
      responseBody?: unknown;
      issues?: ApiErrorIssue[];
    } = {}
  ) {
    super(message, {
      statusCode: options.statusCode ?? 400,
      code: "VALIDATION_ERROR",
      responseBody: options.responseBody,
      issues: options.issues,
    });
  }
}

export class VeraAuthenticationError extends VeraApiError {
  constructor(
    message: string,
    options: {
      statusCode?: number;
      responseBody?: unknown;
    } = {}
  ) {
    super(message, {
      statusCode: options.statusCode ?? 401,
      code: "AUTHENTICATION_ERROR",
      responseBody: options.responseBody,
    });
  }
}

export class VeraNotFoundError extends VeraApiError {
  constructor(
    message: string,
    options: {
      responseBody?: unknown;
    } = {}
  ) {
    super(message, {
      statusCode: 404,
      code: "NOT_FOUND",
      responseBody: options.responseBody,
    });
  }
}

export class VeraMaxAttemptsError extends VeraApiError {
  constructor(
    message: string,
    options: {
      responseBody?: unknown;
    } = {}
  ) {
    super(message, {
      statusCode: 400,
      code: "MAX_ATTEMPTS_EXCEEDED",
      responseBody: options.responseBody,
    });
  }
}

export class VeraNetworkError extends VeraError {
  constructor(message: string, cause?: unknown) {
    super(message, { code: "NETWORK_ERROR", cause });
  }
}

export class VeraTimeoutError extends VeraError {
  constructor(message: string, cause?: unknown) {
    super(message, { code: "TIMEOUT_ERROR", cause });
  }
}

export class VeraWebhookSignatureError extends VeraError {
  constructor(message: string) {
    super(message, { code: "INVALID_WEBHOOK_SIGNATURE" });
  }
}
