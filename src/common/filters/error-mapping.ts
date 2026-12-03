import { HttpException } from "@nestjs/common";
import { AppError } from "../errors/app-error.js";
import type { ResponseHeaders } from "../errors/app-error.js";
import { classifyDatabaseUnavailable } from "../errors/database-unavailable.js";

export interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export interface MappedError {
  status: number;
  body: ErrorBody;
  isUnexpected: boolean;
  // Only present when the error carries headers.
  headers?: ResponseHeaders;
  // Only present when the database could not be reached. A fixed label (an error
  // code or a name such as pool_timeout), safe to log. Never a message.
  databaseUnavailableLabel?: string;
}

const INTERNAL_MESSAGE = "Something went wrong";

const CODE_BY_STATUS: Readonly<Record<number, { code: string; message: string }>> = {
  400: { code: "bad_request", message: "Bad request" },
  401: { code: "unauthenticated", message: "Authentication required" },
  403: { code: "forbidden", message: "Not allowed" },
  404: { code: "not_found", message: "Resource not found" },
  409: { code: "conflict", message: "Conflict" },
  413: { code: "payload_too_large", message: "Request body is too large" },
  415: { code: "unsupported_media_type", message: "Unsupported media type" },
  422: { code: "validation_error", message: "Validation failed" },
  429: { code: "rate_limited", message: "Too many requests" },
  503: { code: "service_unavailable", message: "Service unavailable" },
};

function build(code: string, message: string, details?: unknown): ErrorBody {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

function internal(): MappedError {
  return {
    status: 500,
    body: build("internal_error", INTERNAL_MESSAGE),
    isUnexpected: true,
  };
}

export function mapException(exception: unknown): MappedError {
  if (exception instanceof AppError) {
    const hasHeaders = exception.headers !== undefined && Object.keys(exception.headers).length > 0;
    return {
      status: exception.status,
      body: build(exception.code, exception.message, exception.details),
      isUnexpected: exception.status >= 500,
      ...(hasHeaders ? { headers: exception.headers } : {}),
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    if (status >= 500 && status !== 503) {
      return internal();
    }
    const known = CODE_BY_STATUS[status];
    if (known !== undefined) {
      const isMalformedJson = status === 400 && exception.cause instanceof SyntaxError;
      return {
        status,
        body: build(known.code, isMalformedJson ? "Malformed JSON body" : known.message),
        isUnexpected: status >= 500,
      };
    }
    if (status < 500) {
      return {
        status,
        body: build("bad_request", "Bad request"),
        isUnexpected: false,
      };
    }
  }

  // A database that cannot be reached is 503 for every route, not only /health.
  // The body is fixed: nothing of the original error reaches the client.
  const unavailableLabel = classifyDatabaseUnavailable(exception);
  if (unavailableLabel !== undefined) {
    const known = CODE_BY_STATUS[503];
    return {
      status: 503,
      body: build(known?.code ?? "service_unavailable", known?.message ?? "Service unavailable"),
      isUnexpected: false,
      databaseUnavailableLabel: unavailableLabel,
    };
  }

  return internal();
}
