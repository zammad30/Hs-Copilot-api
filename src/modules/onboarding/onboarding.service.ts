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
import type { SignUpInput } from "./onboarding.schemas.js";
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
      if (
        readDatabaseErrorCode(error) === UNIQUE_VIOLATION &&
        readDatabaseConstraint(error) === USERS_EMAIL_CONSTRAINT
      ) {
        throw new AppError(409, "email_taken", "Email is already in use");
      }
      throw error;
    }

    if (previousToken !== undefined) {
      await this.sessions.revokeIfPresent(previousToken);
    }
    return result;
  }
}
