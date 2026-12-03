import { Injectable } from "@nestjs/common";
import { AppError } from "../../common/errors/app-error.js";
import { readDatabaseConstraint, readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import { AuthService } from "../auth/auth.service.js";
import type { SignInResult } from "../auth/auth.service.js";
import { SessionService } from "../auth/session.service.js";
import { MembersService } from "../members/members.service.js";
import { ReviewRulesService } from "../review-rules/review-rules.service.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import type { AcceptInviteInput, SignUpInput } from "./onboarding.schemas.js";
import { deriveWorkspaceName } from "./workspace-name.js";

const UNIQUE_VIOLATION = "23505";
const USERS_EMAIL_CONSTRAINT = "users_email_key";

@Injectable()
export class OnboardingService {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly workspaces: WorkspacesService,
    private readonly members: MembersService,
    private readonly reviewRules: ReviewRulesService,
    private readonly runner: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  // The password is hashed first, outside the transaction (a transaction holds
  // one pooled connection and the hash is slow). Then one transaction writes, in
  // the order of the foreign keys: workspace, member, review rules, user and
  // session. A duplicate email rolls everything back and is mapped to 409 only
  // after the rollback is done. The session of an incoming cookie is revoked
  // after the commit, so a failed sign-up revokes nothing.
  async signUp(input: SignUpInput, previousToken: string | undefined): Promise<SignInResult> {
    const password = await this.auth.prepareCredentials(input.password);
    const workspaceId = parseWorkspaceId(this.ids.newId());
    const userId = this.ids.newId();
    const now = this.clock.now();
    const workspaceName = deriveWorkspaceName(input.name);

    let result: SignInResult;
    try {
      result = await this.runner.run(async (tx) => {
        await this.workspaces.createFree(workspaceId, workspaceName, now, tx);
        await this.members.createFirstAdmin(
          workspaceId,
          { memberId: userId, email: input.email },
          now,
          tx,
        );
        await this.reviewRules.createDefaults(workspaceId, now, tx);
        return this.auth.createAccount(
          {
            workspaceId,
            userId,
            email: input.email,
            name: input.name,
            workspaceName,
            role: "admin",
            password,
            now,
          },
          tx,
        );
      });
    } catch (error) {
      throw mapEmailTaken(error);
    }

    if (previousToken !== undefined) {
      await this.sessions.revokeIfPresent(previousToken);
    }
    return result;
  }

  // The unlocked token check comes first, so a token that cannot work costs no
  // scrypt (2 hashes at once is all the host allows, and the rate limit is per
  // address). Then the password is hashed outside any transaction. The time is
  // read after the hash, so the expiry is judged when the rows are written. One
  // transaction: lock the member row and check the token again, make the member
  // active, then insert the user (same id as the member) and the session. The
  // workspace row is never locked here. A user with this email in another
  // workspace gives 409 and rolls everything back, so the invite stays valid. The
  // catch is outside run(), so the rollback is finished before the error is
  // mapped. The session of an incoming cookie is revoked after the commit only.
  // The email and the role come from the invite, not from the request.
  async acceptInvite(
    input: AcceptInviteInput,
    previousToken: string | undefined,
  ): Promise<SignInResult> {
    await this.members.assertInviteUsable(input.token, this.clock.now());
    const password = await this.auth.prepareCredentials(input.password);
    const now = this.clock.now();

    let result: SignInResult;
    try {
      result = await this.runner.run(async (tx) => {
        const invite = await this.members.activateInvite(input.token, now, tx);
        return this.auth.createAccount(
          {
            workspaceId: invite.workspaceId,
            userId: invite.memberId,
            email: invite.email,
            name: input.name,
            workspaceName: invite.workspaceName,
            role: invite.role,
            password,
            now,
          },
          tx,
        );
      });
    } catch (error) {
      throw mapEmailTaken(error);
    }

    if (previousToken !== undefined) {
      await this.sessions.revokeIfPresent(previousToken);
    }
    return result;
  }
}

// Only a unique violation of users.email is "email taken". Any other database
// error is returned as it is and stays a 500.
function mapEmailTaken(error: unknown): unknown {
  if (
    readDatabaseErrorCode(error) === UNIQUE_VIOLATION &&
    readDatabaseConstraint(error) === USERS_EMAIL_CONSTRAINT
  ) {
    return new AppError(409, "email_taken", "Email is already in use");
  }
  return error;
}
