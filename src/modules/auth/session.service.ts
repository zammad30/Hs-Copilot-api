import { Injectable, Logger } from "@nestjs/common";
import { AppError } from "../../common/errors/app-error.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { SESSION_MAX_AGE_SECONDS } from "../../common/http/session-cookie.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { Clock } from "../../common/time/clock.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { Transaction } from "../../database/transaction.js";
import { generateSessionToken, hashSessionToken } from "./session-token.js";
import { SessionRepository } from "./session.repository.js";
import type { SessionLookup } from "./session.repository.js";

export const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
export const SESSION_LIFETIME_MS = SESSION_MAX_AGE_SECONDS * 1000;
export const SESSION_SWEEP_INTERVAL_MS = 60_000;
export const SESSION_SWEEP_BATCH_SIZE = 100;

export interface CreatedSession {
  // Goes into the cookie once. Never log it or put it in a body.
  readonly token: string;
  readonly issuedAt: Date;
}

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);
  private lastSweepAt: number | undefined;

  constructor(
    private readonly repository: SessionRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  // Makes a session for this user with a new random token. The token is returned
  // once (for the cookie) and only its hash is stored. issuedAt is the time of
  // the row, so the cookie can use the same time. A transaction, when given, is
  // only passed on to the repository.
  async createSession(
    workspaceId: WorkspaceId,
    userId: string,
    tx?: Transaction,
  ): Promise<CreatedSession> {
    const issuedAt = this.clock.now();
    const token = generateSessionToken();
    await this.repository.createSession(
      workspaceId,
      userId,
      {
        id: this.ids.newId(),
        tokenHash: hashSessionToken(token),
        createdAt: issuedAt,
        expiresAt: new Date(issuedAt.getTime() + SESSION_LIFETIME_MS),
      },
      tx,
    );
    return { token, issuedAt };
  }

  // Removes a small batch of expired sessions, at most once a minute per process
  // (time from the Clock). Never rejects: a failure is logged by code only. The
  // minute starts before the delete, so a failing sweep is not retried at once.
  // The throttle only saves work, correctness does not depend on it, so a restart
  // that forgets it is fine.
  async sweepExpiredIfDue(): Promise<void> {
    const now = this.clock.now();
    if (
      this.lastSweepAt !== undefined &&
      now.getTime() - this.lastSweepAt < SESSION_SWEEP_INTERVAL_MS
    ) {
      return;
    }
    this.lastSweepAt = now.getTime();
    try {
      await this.repository.deleteExpired(now, SESSION_SWEEP_BATCH_SIZE);
    } catch (error) {
      this.logger.warn(`Expired session sweep failed (code ${this.codeOf(error)})`);
    }
  }

  // Deletes the session of a cookie that came with a sign-in. Best effort: a
  // failure is logged by code only and never reaches the caller.
  async revokeIfPresent(token: string): Promise<void> {
    try {
      await this.repository.deleteByTokenHash(hashSessionToken(token));
    } catch (error) {
      this.logger.warn(`Previous session could not be deleted (code ${this.codeOf(error)})`);
    }
  }

  // Returns the user of a valid session, or undefined for an unknown, expired
  // or removed one. The token is never logged or returned.
  async authenticate(token: string): Promise<AuthenticatedUser | undefined> {
    const now = this.clock.now();
    const found = await this.repository.findByTokenHash(hashSessionToken(token), now);
    if (found === undefined) {
      return undefined;
    }
    await this.touch(found, now);
    return Object.freeze({
      userId: found.userId,
      workspaceId: found.workspaceId,
      email: found.email,
      name: found.name,
      role: found.role,
      workspaceName: found.workspaceName,
    });
  }

  // Deletes the session of this token, if there is one. Always the same result
  // for a known and an unknown token. A database failure is logged by code only
  // and becomes a plain 503, so the driver text and the stack never leave.
  async signOut(token: string | undefined): Promise<void> {
    if (token === undefined) {
      return;
    }
    try {
      await this.repository.deleteByTokenHash(hashSessionToken(token));
    } catch (error) {
      this.logger.warn(`Sign-out could not delete the session (code ${this.codeOf(error)})`);
      throw new AppError(503, "service_unavailable", "Service unavailable");
    }
  }

  // Renames the signed-in user. The user comes from the guard, so the ids are
  // never the client's. The copies of the old name in audit entries and
  // createdBy stay as they are (contract).
  async updateUserName(user: AuthenticatedUser, name: string): Promise<void> {
    const changed = await this.repository.updateUserName(
      user.workspaceId,
      user.userId,
      name,
      this.clock.now(),
    );
    if (changed === 0) {
      // The user was removed between the guard and this update.
      throw new AppError(401, "unauthenticated", "Authentication required");
    }
  }

  // Both updates are conditional on the stored time, so concurrent requests
  // write at most once. The checks on the looked-up times only save a round
  // trip on most requests. A failed touch never fails the request.
  private async touch(found: SessionLookup, now: Date): Promise<void> {
    const staleBefore = new Date(now.getTime() - SESSION_TOUCH_INTERVAL_MS);
    const jobs: Promise<number>[] = [];
    if (found.lastUsedAt <= staleBefore) {
      const newExpiresAt = new Date(now.getTime() + SESSION_LIFETIME_MS);
      jobs.push(
        this.repository.touchSession(
          found.workspaceId,
          found.sessionId,
          now,
          staleBefore,
          newExpiresAt,
        ),
      );
    }
    if (found.lastActiveAt === null || found.lastActiveAt <= staleBefore) {
      jobs.push(
        this.repository.touchMemberActivity(found.workspaceId, found.userId, now, staleBefore),
      );
    }
    const results = await Promise.allSettled(jobs);
    for (const result of results) {
      if (result.status === "rejected") {
        this.logger.warn(`Session touch failed (code ${this.codeOf(result.reason)})`);
      }
    }
  }

  private codeOf(error: unknown): string {
    return readDatabaseErrorCode(error) ?? "none";
  }
}
