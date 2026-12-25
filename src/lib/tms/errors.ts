import { redactSensitiveText } from "@/lib/security/pii";

/**
 * Base error for all TMS client failures.
 * Always sanitizes message text so API keys, phone numbers, or secrets never leak.
 */
export class TmsError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(redactSensitiveText(message), options);
    this.name = "TmsError";
  }
}

export class TmsApiError extends TmsError {
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly responseBody?: unknown;

  constructor(params: {
    message: string;
    status: number;
    retryable: boolean;
    retryAfterMs?: number;
    responseBody?: unknown;
  }) {
    super(params.message);
    this.name = "TmsApiError";
    this.status = params.status;
    this.retryable = params.retryable;
    this.retryAfterMs = params.retryAfterMs;
    this.responseBody = params.responseBody;
  }
}

export class TmsRateLimitError extends TmsApiError {
  constructor(retryAfterMs: number, message = "TMS rate limit exceeded (429)") {
    super({
      message,
      status: 429,
      retryable: true,
      retryAfterMs,
    });
    this.name = "TmsRateLimitError";
  }
}

export class TmsTimeoutError extends TmsError {
  readonly timeoutMs: number;

  constructor(timeoutMs: number, message?: string) {
    super(message ?? `TMS request timed out after ${timeoutMs}ms`);
    this.name = "TmsTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}
