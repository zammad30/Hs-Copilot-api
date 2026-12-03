export interface ValidationIssue {
  path: string;
  message: string;
}

export type ResponseHeaders = Readonly<Record<string, string>>;

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  // Extra response headers the global filter sets, for example Retry-After.
  readonly headers: ResponseHeaders | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    headers?: ResponseHeaders,
  ) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

// The header and details.retryAfterSeconds come from one number, so they cannot disagree.
export class RateLimitedError extends AppError {
  constructor(retryAfterSeconds: number) {
    if (!Number.isInteger(retryAfterSeconds) || retryAfterSeconds < 1) {
      throw new RangeError("retryAfterSeconds must be an integer of at least 1");
    }
    super(
      429,
      "rate_limited",
      "Too many requests",
      { retryAfterSeconds },
      { "Retry-After": String(retryAfterSeconds) },
    );
    this.name = "RateLimitedError";
  }
}

// The five reasons of the contract (Limit errors).
export type PlanLimitReason =
  "classifications" | "batch_uploads" | "batch_rows" | "seats" | "feature";

export class PlanLimitReachedError extends AppError {
  constructor(reason: PlanLimitReason, limit: number, used: number) {
    super(403, "plan_limit_reached", "Plan limit reached", { reason, limit, used });
    this.name = "PlanLimitReachedError";
  }
}

export class ValidationFailedError extends AppError {
  constructor(issues: readonly ValidationIssue[]) {
    super(422, "validation_error", "Validation failed", { issues });
    this.name = "ValidationFailedError";
  }
}
