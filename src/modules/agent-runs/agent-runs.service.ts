import { Injectable } from "@nestjs/common";
import type { AgentRunStep } from "../../common/classification/classification-constants.js";
import { isExpired } from "../../common/classification/classification-expiry.js";
import { AppError } from "../../common/errors/app-error.js";
import { isUuidV4 } from "../../common/ids/uuid.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { Clock } from "../../common/time/clock.js";
import type { Transaction } from "../../database/transaction.js";
import { WorkspacesService } from "../workspaces/workspaces.service.js";
import { AgentRunRepository } from "./agent-runs.repository.js";
import type { NewAgentRun } from "./agent-runs.repository.js";
import { agentRunResponseSchema } from "./agent-runs.schemas.js";
import type { AgentRunResponse } from "./agent-runs.schemas.js";

// The thin service other modules use: the repository stays private.
@Injectable()
export class AgentRunsService {
  constructor(
    private readonly repository: AgentRunRepository,
    private readonly workspaces: WorkspacesService,
    private readonly clock: Clock,
  ) {}

  // The transaction is only passed on. A classification creates its run in its own
  // transaction, so a run never exists without its classification.
  async recordRun(workspaceId: WorkspaceId, run: NewAgentRun, tx: Transaction): Promise<void> {
    await this.repository.insert(workspaceId, run, tx);
  }

  async completeRun(
    workspaceId: WorkspaceId,
    classificationId: string,
    steps: readonly AgentRunStep[],
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    await this.repository.completeByClassification(workspaceId, classificationId, steps, now, tx);
  }

  async recordRuns(
    workspaceId: WorkspaceId,
    runs: readonly NewAgentRun[],
    tx: Transaction,
  ): Promise<void> {
    await this.repository.insertMany(workspaceId, runs, tx);
  }

  // GET /agent-runs/:id, a pure read (contract, Agent runs). A run can be read as
  // long as its classification exists and is not expired. A run is made in the same
  // instant as its classification, so its own creation time gives the expiry, and
  // this module never reads a table of a module above it. An unknown id, a
  // malformed id, another workspace's run and an expired one are the same 404.
  async get(workspaceId: WorkspaceId, id: string): Promise<AgentRunResponse> {
    if (!isUuidV4(id)) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const run = await this.repository.findById(workspaceId, id);
    if (run === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const { limits } = await this.workspaces.getPlanLimits(workspaceId);
    if (isExpired(run.createdAt, limits.auditRetentionDays, this.clock.now())) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    return agentRunResponseSchema.parse({
      id: run.id,
      classificationId: run.classificationId,
      steps: run.steps,
      ...(run.question === null ? {} : { question: run.question }),
      ...(run.error === null ? {} : { error: run.error }),
    });
  }
}
