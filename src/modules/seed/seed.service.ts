import { Injectable } from "@nestjs/common";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { Clock } from "../../common/time/clock.js";
import { generateToken, hashToken } from "../../common/tokens/opaque-token.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import { PasswordHasher } from "../auth/password-hasher.service.js";
import { ReviewRulesService } from "../review-rules/review-rules.service.js";
import { formatAlreadySeeded, formatFailure, formatPartial, formatSeeded } from "./seed.output.js";
import { DEMO_ACTIVE_COUNT, DEMO_EMAILS, buildSeedPlan } from "./seed.plan.js";
import { SeedRepository } from "./seed.repository.js";
import { classifySeedState } from "./seed.state.js";

export type SeedOutcome = "seeded" | "already_seeded" | "partial";

// What the command prints and the exit code it sets.
export interface SeedReport {
  readonly text: string;
  readonly exitCode: 0 | 1;
}

@Injectable()
export class SeedService {
  constructor(
    private readonly repository: SeedRepository,
    private readonly hasher: PasswordHasher,
    private readonly reviewRules: ReviewRulesService,
    private readonly runner: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  // Reads the state first, outside any transaction: a complete or partial demo
  // hashes nothing. For an empty database the password is hashed once per active
  // person (each with its own salt) before the transaction, because a
  // transaction holds one pooled connection and a hash is slow. Then one
  // transaction checks the state again, writes everything and commits. The
  // invite token is made, hashed and thrown away, so nobody can accept the
  // invite (an admin can resend it).
  async seed(password: string): Promise<SeedOutcome> {
    const state = classifySeedState(await this.repository.findDemoData(DEMO_EMAILS));
    if (state === "complete") {
      return "already_seeded";
    }
    if (state === "partial") {
      return "partial";
    }

    const passwordHashes = await Promise.all(
      Array.from({ length: DEMO_ACTIVE_COUNT }, () => this.hasher.hash(password)),
    );
    const inviteTokenHash = hashToken(generateToken());
    const now = this.clock.now();
    const plan = buildSeedPlan({ now, ids: this.ids, passwordHashes, inviteTokenHash });

    return this.runner.run(async (tx): Promise<SeedOutcome> => {
      const current = classifySeedState(await this.repository.findDemoData(DEMO_EMAILS, tx));
      if (current === "complete") {
        return "already_seeded";
      }
      if (current === "partial") {
        return "partial";
      }
      const workspaceId = plan.workspace.id;
      await this.repository.insertWorkspace(plan.workspace, tx);
      for (const member of plan.members) {
        await this.repository.insertMember(workspaceId, member, tx);
      }
      await this.reviewRules.createDefaults(workspaceId, now, tx);
      for (const user of plan.users) {
        await this.repository.insertUser(workspaceId, user, tx);
      }
      return "seeded";
    });
  }

  // The text and the exit code for the command. Never rejects. A failure prints
  // only the fixed text with the error code, never a message or an object.
  async execute(password: string, description: string): Promise<SeedReport> {
    try {
      const outcome = await this.seed(password);
      if (outcome === "seeded") {
        return { text: formatSeeded(description), exitCode: 0 };
      }
      if (outcome === "already_seeded") {
        return { text: formatAlreadySeeded(description), exitCode: 0 };
      }
      return { text: formatPartial(), exitCode: 1 };
    } catch (error) {
      return { text: formatFailure(readDatabaseErrorCode(error)), exitCode: 1 };
    }
  }
}
