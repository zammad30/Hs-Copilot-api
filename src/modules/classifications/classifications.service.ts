import { Injectable, Logger } from "@nestjs/common";
import { expiryCutoff } from "../../common/classification/classification-expiry.js";
import { AppError } from "../../common/errors/app-error.js";
import { readDatabaseErrorCode } from "../../common/errors/error-code.js";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { formatHsCode } from "../../common/hs-code/hs-code.js";
import { IdGenerator } from "../../common/ids/id-generator.js";
import { isUuidV4 } from "../../common/ids/uuid.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import { TransactionRunner } from "../../database/transaction-runner.js";
import { AgentRunsService } from "../agent-runs/agent-runs.service.js";
import { ClassificationEngine } from "../agent-runs/classification-engine.js";
import { TariffService } from "../tariff/tariff.service.js";
import { UsageService } from "../workspaces/usage.service.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import { ClassificationRepository } from "./classifications.repository.js";
import {
  classificationResponseSchema,
  createClassificationResponseSchema,
  toClassificationResponse,
} from "./classifications.schemas.js";
import type {
  ClassificationResponse,
  CreateClassificationInput,
  CreateClassificationResponse,
} from "./classifications.schemas.js";

// The cleanup of expired records runs at most this often per process, and removes
// at most this many rows each time (contract, Expiry: "removed later by a cleanup
// that runs on write requests"). Reads already hide expired records, so the
// throttle only saves work and a restart that forgets it is fine.
export const CLEANUP_INTERVAL_MS = 60_000;
export const CLEANUP_BATCH_SIZE = 100;

export const AI_AGENT_ACTOR = "AI agent";

// Checked in the service and not in a pipe, like the member ids: the contract
// order is 422 first, then 404, and a path pipe would run before the body schema.
// A malformed id is the same 404 as an unknown one.
export function requireWellFormedId(id: string): void {
  if (!isUuidV4(id)) {
    throw new AppError(404, "not_found", "Resource not found");
  }
}

@Injectable()
export class ClassificationsService {
  private readonly logger = new Logger(ClassificationsService.name);
  private lastCleanupAt: number | undefined;

  constructor(
    private readonly repository: ClassificationRepository,
    private readonly runner: TransactionRunner,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly engine: ClassificationEngine,
    private readonly agentRuns: AgentRunsService,
    private readonly tariff: TariffService,
    private readonly usage: UsageService,
    private readonly workspaces: WorkspacesService,
  ) {}

  // POST /classifications. One transaction creates the record, its path snapshot,
  // the two audit entries, the completed run and the usage count, so a refusal by
  // the plan (the count is the last step) leaves nothing behind and a success
  // stands or falls as a whole. The stub engine finishes the run inside the same
  // transaction (docs/decisions.md, Phase 5), so a record is never visible in the
  // placeholder state. The engine runs before the transaction: it holds no
  // connection while it works, which matters once it is the slow AI service.
  async create(
    user: AuthenticatedUser,
    input: CreateClassificationInput,
  ): Promise<CreateClassificationResponse> {
    const now = this.clock.now();
    const workspaceId = user.workspaceId;
    const classificationId = this.ids.newId();
    const agentRunId = this.ids.newId();

    const result = await this.engine.classify({
      description: input.description,
      attributes: input.attributes,
      jurisdiction: input.jurisdiction,
    });
    // Before the transaction, like the engine: plain reads that hold no connection of
    // the transaction. A destination with real data gets real titles in the path.
    const path = (await this.tariff.pathResolver(input.jurisdiction, [result.suggestedCode]))(
      result.suggestedCode,
    );

    await this.runner.run(async (tx) => {
      await this.repository.insert(
        workspaceId,
        {
          id: classificationId,
          description: input.description,
          material: input.attributes.material,
          intendedUse: input.attributes.intendedUse,
          origin: input.attributes.origin,
          jurisdiction: input.jurisdiction,
          suggestedCode: result.suggestedCode,
          confidence: result.confidence,
          status: "needs_review",
          candidates: result.candidates.map((candidate) => ({
            ...candidate,
            reasoning: candidate.reasoning.map((item) => ({ ...item })),
          })),
          evidence: result.evidence.map((item) => ({ ...item })),
          path,
          model: result.model,
          createdBy: user.name,
          now,
        },
        tx,
      );
      await this.repository.insertAuditEntry(
        workspaceId,
        {
          id: this.ids.newId(),
          classificationId,
          at: now,
          actor: user.name,
          action: "created",
          detail: "Classification created",
        },
        tx,
      );
      await this.repository.insertAuditEntry(
        workspaceId,
        {
          id: this.ids.newId(),
          classificationId,
          at: now,
          actor: AI_AGENT_ACTOR,
          action: "research_completed",
          detail: `Research completed. Top candidate ${formatHsCode(result.suggestedCode)} at ${result.confidence.toFixed(1)}%`,
        },
        tx,
      );
      await this.agentRuns.recordRun(
        workspaceId,
        { id: agentRunId, classificationId, steps: result.steps, now },
        tx,
      );
      // Last, so the counter row locks are held for the shortest time. A refusal
      // throws and rolls back everything above.
      await this.usage.consumeClassifications(workspaceId, 1, now, tx);
    });

    return createClassificationResponseSchema.parse({ classificationId, agentRunId });
  }

  // GET /classifications/:id. An unknown id, another workspace's id, a malformed
  // id and an expired record are all the same 404 (contract, Conventions).
  async get(user: AuthenticatedUser, id: string): Promise<ClassificationResponse> {
    requireWellFormedId(id);
    const now = this.clock.now();
    const { limits } = await this.workspaces.getPlanLimits(user.workspaceId);
    const retentionDays = limits.auditRetentionDays;
    const row = await this.repository.findById(user.workspaceId, id, {
      createdAfter: expiryCutoff(now, retentionDays),
    });
    if (row === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const auditTrail = await this.repository.listAuditEntries(user.workspaceId, id);
    return classificationResponseSchema.parse(
      toClassificationResponse({ row, auditTrail, retentionDays }),
    );
  }

  // The cleanup after a write request: removes expired records of the workspace
  // that wrote, at most CLEANUP_BATCH_SIZE, skipping locked rows, and at most once
  // a minute per process (same pattern as the session sweep). The minute starts
  // before the delete, so a failing cleanup is not retried at once. A failure is
  // logged by code only and never reaches the caller.
  async cleanupExpiredIfDue(workspaceId: WorkspaceId): Promise<void> {
    const now = this.clock.now();
    if (
      this.lastCleanupAt !== undefined &&
      now.getTime() - this.lastCleanupAt < CLEANUP_INTERVAL_MS
    ) {
      return;
    }
    this.lastCleanupAt = now.getTime();
    try {
      const { limits } = await this.workspaces.getPlanLimits(workspaceId);
      await this.repository.deleteExpired(
        workspaceId,
        expiryCutoff(now, limits.auditRetentionDays),
        CLEANUP_BATCH_SIZE,
      );
    } catch (error) {
      this.logger.warn(
        `Expired classification cleanup failed (code ${readDatabaseErrorCode(error) ?? "none"})`,
      );
    }
  }
}
