export interface ValidationIssue {
  path: string;
  message: string;
}

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class ValidationFailedError extends AppError {
  constructor(issues: readonly ValidationIssue[]) {
    super(422, "validation_error", "Validation failed", { issues });
    this.name = "ValidationFailedError";
  }
}
