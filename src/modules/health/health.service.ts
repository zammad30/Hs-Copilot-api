import { Injectable, Logger } from "@nestjs/common";
import { AppError } from "../../common/errors/app-error.js";
import { readErrorCode } from "../../common/errors/error-code.js";
import { HealthRepository } from "./health.repository.js";

export interface HealthStatus {
  status: "ok";
}

export const DATABASE_PING_TIMEOUT_MS = 3000;

class PingTimeoutError extends Error {}

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new PingTimeoutError());
    }, ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("Database ping failed"));
      },
    );
  });
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);
  private inFlight: Promise<void> | undefined;

  constructor(private readonly healthRepository: HealthRepository) {}

  async check(): Promise<HealthStatus> {
    try {
      await withTimeout(this.sharedPing(), DATABASE_PING_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof PingTimeoutError) {
        // A ping stuck on a dead socket must not be shared with later requests.
        this.inFlight = undefined;
      }
      const reason = error instanceof PingTimeoutError ? "timeout" : readErrorCode(error);
      this.logger.warn(`Database ping failed (${reason ?? "no code"})`);
      throw new AppError(503, "service_unavailable", "Service unavailable");
    }
    return { status: "ok" };
  }

  // Requests that arrive while a ping runs share it, so a down database does
  // not queue one checkout per request.
  private sharedPing(): Promise<void> {
    if (this.inFlight === undefined) {
      this.inFlight = this.pingWithOneRetry().finally(() => {
        this.inFlight = undefined;
      });
    }
    return this.inFlight;
  }

  // The ping is idempotent, so one retry is safe (the database may be waking up).
  private async pingWithOneRetry(): Promise<void> {
    try {
      await this.healthRepository.ping();
    } catch {
      await this.healthRepository.ping();
    }
  }
}
