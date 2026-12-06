import { Injectable } from "@nestjs/common";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import { Clock } from "../../common/time/clock.js";
import { generateToken, hashToken } from "../../common/tokens/opaque-token.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import type { Transaction } from "../../database/transaction.js";
import { AgentRunsService } from "../agent-runs/agent-runs.service.js";
import { ClassificationEngine } from "../agent-runs/classification-engine.js";
import { PasswordHasher } from "../auth/password-hasher.service.js";
import { ReviewRulesService } from "../review-rules/review-rules.service.js";
import { TariffService } from "../tariff/tariff.service.js";
import type { PathResolver } from "../tariff/tariff.service.js";
import { UsageService } from "../workspaces/usage.service.js";
import {
  formatAlreadySeeded,
  formatFailure,
  formatPartial,
  formatSeeded,
  formatToppedUp,
} from "./seed.output.js";
import { DEMO_ACTIVE_COUNT, DEMO_EMAILS, buildSeedPlan } from "./seed.plan.js";
import { SeedRepository } from "./seed.repository.js";
import { SAMPLE_SPECS, buildSampleRecords } from "./seed.samples.js";
import type { SampleRecord } from "./seed.samples.js";
import { classifySeedState, demoWorkspaceIdOf } from "./seed.state.js";

export type SeedOutcome = "seeded" | "topped_up" | "already_seeded" | "partial";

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
    private readonly engine: ClassificationEngine,
    private readonly tariff: TariffService,
    private readonly agentRuns: AgentRunsService,
    private readonly usage: UsageService,
  ) {}

  // Reads the state first, outside any transaction. A partial demo is refused. A
  // complete demo (decided by the five emails only) is topped up with the sample
  // classifications when its workspace has none, and is otherwise left alone, so
  // the command can be run again on a database seeded by an earlier version, and
  // after the sample records expired. For an empty database the password is hashed
  // once per active person (each with its own salt) and the sample results are
  // made before the transaction, because a transaction holds one pooled
  // connection and both are slow. Then one transaction checks the state again,
  // writes everything and commits. The invite token is made, hashed and thrown
  // away, so nobody can accept the invite (an admin can resend it).
  async seed(password: string): Promise<SeedOutcome> {
    const found = await this.repository.findDemoData(DEMO_EMAILS);
    const state = classifySeedState(found);
    if (state === "partial") {
      return "partial";
    }
    if (state === "complete") {
      const existing = demoWorkspaceIdOf(found);
      if (existing === undefined) {
        return "partial";
      }
      return this.topUpSamples(parseWorkspaceId(existing));
    }

    const passwordHashes = await Promise.all(
      Array.from({ length: DEMO_ACTIVE_COUNT }, () => this.hasher.hash(password)),
    );
    const inviteTokenHash = hashToken(generateToken());
    const now = this.clock.now();
    const plan = buildSeedPlan({ now, ids: this.ids, passwordHashes, inviteTokenHash });
    const samples = await this.prepareSamples(now);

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
      await this.writeSamples(workspaceId, samples, now, tx);
      return "seeded";
    });
  }

  // The second step: the sample classifications of a complete demo that has none.
  // Two seeds run at the same moment could both pass the count and write twice (it
  // is a manual command, there is no lock for it).
  private async topUpSamples(workspaceId: WorkspaceId): Promise<SeedOutcome> {
    if ((await this.repository.countClassifications(workspaceId)) > 0) {
      return "already_seeded";
    }
    const now = this.clock.now();
    const samples = await this.prepareSamples(now);
    return this.runner.run(async (tx): Promise<SeedOutcome> => {
      if ((await this.repository.countClassifications(workspaceId, tx)) > 0) {
        return "already_seeded";
      }
      await this.writeSamples(workspaceId, samples, now, tx);
      return "topped_up";
    });
  }

  // The stub engine and the tariff module give the results, so the samples look
  // like what POST /classifications makes and stay marked as sample data.
  private async prepareSamples(now: Date): Promise<SampleRecord[]> {
    const results = await Promise.all(
      SAMPLE_SPECS.map((spec) =>
        this.engine.classify({
          description: spec.description,
          attributes: {
            ...(spec.material === undefined ? {} : { material: spec.material }),
            ...(spec.intendedUse === undefined ? {} : { intendedUse: spec.intendedUse }),
            ...(spec.origin === undefined ? {} : { origin: spec.origin }),
          },
          jurisdiction: spec.jurisdiction,
        }),
      ),
    );
    // The pure builder is synchronous, so the tariff lines for the paths are loaded
    // first, one query per destination. A destination without imported data gets
    // the sample path.
    const codesByJurisdiction = new Map<Jurisdiction, string[]>();
    for (const [index, spec] of SAMPLE_SPECS.entries()) {
      const codes = codesByJurisdiction.get(spec.jurisdiction) ?? [];
      codes.push(results[index]?.suggestedCode ?? "");
      for (const step of spec.steps) {
        if (step.action === "override") {
          codes.push(step.code);
        }
      }
      codesByJurisdiction.set(spec.jurisdiction, codes);
    }
    const resolvers = new Map<Jurisdiction, PathResolver>();
    for (const [jurisdiction, codes] of codesByJurisdiction) {
      resolvers.set(
        jurisdiction,
        await this.tariff.pathResolver(
          jurisdiction,
          codes.filter((code) => code !== ""),
        ),
      );
    }
    return buildSampleRecords({
      now,
      ids: this.ids,
      results,
      pathFor: (jurisdiction, digits) =>
        resolvers.get(jurisdiction)?.(digits) ?? this.tariff.buildPath(jurisdiction, digits),
    });
  }

  // Records, audit entries, completed runs and, last, the usage counters, in one
  // transaction. Usage grows through the same service as the create route, so the
  // counters match what these records would have used.
  private async writeSamples(
    workspaceId: WorkspaceId,
    samples: readonly SampleRecord[],
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    for (const sample of samples) {
      await this.repository.insertClassification(workspaceId, sample.classification, tx);
      for (const entry of sample.auditEntries) {
        await this.repository.insertAuditEntry(workspaceId, entry, tx);
      }
      await this.agentRuns.recordRun(
        workspaceId,
        {
          id: sample.run.id,
          classificationId: sample.run.classificationId,
          steps: sample.run.steps,
          now: sample.run.createdAt,
        },
        tx,
      );
    }
    await this.usage.consumeClassifications(workspaceId, samples.length, now, tx);
  }

  // The text and the exit code for the command. Never rejects. A failure prints
  // only the fixed text with the error code, never a message or an object.
  async execute(password: string, description: string): Promise<SeedReport> {
    try {
      const outcome = await this.seed(password);
      if (outcome === "seeded") {
        return { text: formatSeeded(description), exitCode: 0 };
      }
      if (outcome === "topped_up") {
        return { text: formatToppedUp(description), exitCode: 0 };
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
