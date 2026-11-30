import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { Clock } from "../../common/time/clock.js";
import { normalizeClientIp } from "./client-ip.js";
import { RateLimitRepository } from "./rate-limit.repository.js";
import { RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW_SECONDS } from "./rate-limit.routes.js";
import type { RateLimitScope } from "./rate-limit.routes.js";

const CLEANUP_INTERVAL_MS = 60_000;
const CLEANUP_BATCH_SIZE = 100;

export interface RateLimitDecision {
  readonly isAllowed: boolean;
  readonly retryAfterSeconds: number;
}

// SHA-256 of "<scope>:<normalized address>". Pseudonymized, not anonymous: the
// IPv4 space is small enough to hash every address. Never log the result.
export function buildRateLimitKey(scope: RateLimitScope, clientIp: string | undefined): string {
  return createHash("sha256")
    .update(`${scope}:${normalizeClientIp(clientIp)}`)
    .digest("hex");
}

@Injectable()
export class RateLimitService {
  // Only throttles the cleanup. Correctness does not depend on it, so a restart
  // that forgets it is fine.
  private lastCleanupAt: number | undefined;

  constructor(
    private readonly repository: RateLimitRepository,
    private readonly clock: Clock,
  ) {}

  // Counts one attempt (success or failure) and says whether it may go on.
  async hit(scope: RateLimitScope, clientIp: string | undefined): Promise<RateLimitDecision> {
    const now = this.clock.now();
    const { windowStart, count } = await this.repository.hit(
      buildRateLimitKey(scope, clientIp),
      now,
      RATE_LIMIT_WINDOW_SECONDS,
    );
    const windowEnd = windowStart.getTime() + RATE_LIMIT_WINDOW_SECONDS * 1000;
    return {
      isAllowed: count <= RATE_LIMIT_MAX_REQUESTS,
      retryAfterSeconds: Math.max(1, Math.ceil((windowEnd - now.getTime()) / 1000)),
    };
  }

  // Removes a small batch of rows whose window has ended, at most once a minute
  // per process. Rejects when the delete fails: the caller logs the code.
  async cleanUpIfDue(): Promise<void> {
    const now = this.clock.now();
    if (
      this.lastCleanupAt !== undefined &&
      now.getTime() - this.lastCleanupAt < CLEANUP_INTERVAL_MS
    ) {
      return;
    }
    this.lastCleanupAt = now.getTime();
    const cutoff = new Date(now.getTime() - RATE_LIMIT_WINDOW_SECONDS * 1000);
    await this.repository.deleteExpired(cutoff, CLEANUP_BATCH_SIZE);
  }
}
