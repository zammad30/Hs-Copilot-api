import { Injectable, Logger } from "@nestjs/common";
import { AppError } from "../../common/errors/app-error.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import type { Role } from "../../common/decorators/roles.decorator.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import type { Transaction } from "../../database/transaction.js";
import { authResponseSchema, resetResponseSchema } from "./auth.schemas.js";
import type { AuthResponse, ResetResponse, SignInInput } from "./auth.schemas.js";
import { PasswordHasher } from "./password-hasher.service.js";
import { createPreparedPassword, readPreparedHash } from "./prepared-password.js";
import type { PreparedPassword } from "./prepared-password.js";
import { SessionRepository } from "./session.repository.js";
import type { SignInCandidateWithPasswordHash } from "./session.repository.js";
import { SessionService } from "./session.service.js";

export interface SignInResult {
  readonly response: AuthResponse;
  // For the cookie, once. Never log it or put it in a body.
  readonly token: string;
  readonly issuedAt: Date;
}

export interface NewAccount {
  readonly workspaceId: WorkspaceId;
  // Also the member id (contract version 3).
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly workspaceName: string;
  readonly role: Role;
  readonly password: PreparedPassword;
  readonly now: Date;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly repository: SessionRepository,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly clock: Clock,
  ) {}

  // Same answer for a wrong password and for an unknown email, and the same
  // work: exactly one scrypt through the same limiter, either against the stored
  // hash or against the dummy. No transaction: the hash is slow, the session
  // insert is one statement, and the rehash is best effort.
  async signIn(input: SignInInput, previousToken: string | undefined): Promise<SignInResult> {
    const candidate = await this.repository.findSignInCandidateByEmail(input.email);
    let isValid = false;
    let needsRehash = false;
    if (candidate === undefined) {
      await this.hasher.verifyAgainstDummy(input.password);
    } else {
      ({ isValid, needsRehash } = await this.hasher.verify(input.password, candidate.passwordHash));
    }
    if (candidate === undefined || !isValid) {
      throw new AppError(401, "invalid_credentials", "Invalid email or password");
    }

    // A new token every time, so a cookie planted by someone else never becomes
    // a session.
    const created = await this.sessions.createSession(candidate.workspaceId, candidate.userId);
    if (needsRehash) {
      await this.rehash(candidate, input.password);
    }
    if (previousToken !== undefined) {
      await this.sessions.revokeIfPresent(previousToken);
    }

    return {
      response: authResponseSchema.parse({
        session: {
          userId: candidate.userId,
          email: candidate.email,
          workspaceId: candidate.workspaceId,
          name: candidate.name,
          workspaceName: candidate.workspaceName,
          role: candidate.role,
        },
      }),
      token: created.token,
      issuedAt: created.issuedAt,
    };
  }

  // Hashes the password now, so a flow can do the slow work before it opens a
  // transaction. The handle can only be given back to createAccount.
  async prepareCredentials(password: string): Promise<PreparedPassword> {
    return createPreparedPassword(await this.hasher.hash(password));
  }

  // Inserts the user and the first session inside the caller's transaction (the
  // workspace and the member row must already be in it, because of the composite
  // foreign keys). The hash never leaves this service.
  async createAccount(account: NewAccount, tx: Transaction): Promise<SignInResult> {
    await this.repository.insertUser(
      account.workspaceId,
      {
        id: account.userId,
        email: account.email,
        name: account.name,
        passwordHash: readPreparedHash(account.password),
        createdAt: account.now,
      },
      tx,
    );
    const created = await this.sessions.createSession(account.workspaceId, account.userId, tx);
    return {
      response: authResponseSchema.parse({
        session: {
          userId: account.userId,
          email: account.email,
          workspaceId: account.workspaceId,
          name: account.name,
          workspaceName: account.workspaceName,
          role: account.role,
        },
      }),
      token: created.token,
      issuedAt: created.issuedAt,
    };
  }

  // Called by members (downward) when it removes an active member: deletes the
  // user and, by cascade, every session of that user, inside the caller's
  // transaction. The caller deletes the member row afterwards, because the
  // foreign key from users to members has no cascade.
  async deleteUserAndSessions(
    workspaceId: WorkspaceId,
    userId: string,
    tx: Transaction,
  ): Promise<void> {
    await this.repository.deleteUser(workspaceId, userId, tx);
  }

  // Demo mode (docs/decisions.md): the answer is the same for every email, no
  // email is sent and there is no second step. It takes no email and reads no
  // dependency, so it cannot tell whether an address exists.
  requestPasswordReset(): ResetResponse {
    return resetResponseSchema.parse({ ok: true });
  }

  // The hash is made outside any lock, then stored only while the row still has
  // the hash that was verified. A failure never fails the sign-in, and only the
  // error code is logged.
  private async rehash(
    candidate: SignInCandidateWithPasswordHash,
    password: string,
  ): Promise<void> {
    try {
      const newHash = await this.hasher.hash(password);
      await this.repository.updatePasswordHash(
        candidate.workspaceId,
        candidate.userId,
        candidate.passwordHash,
        newHash,
        this.clock.now(),
      );
    } catch (error) {
      this.logger.warn(`Password rehash failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
    }
  }
}
