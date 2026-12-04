import { Injectable } from "@nestjs/common";
import { AppError } from "../../common/errors/app-error.js";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import type { WorkspaceId } from "../../common/ids/workspace-id.js";
import { PLAN_IDS } from "../../common/plans/plan-id.js";
import type { PlanId } from "../../common/plans/plan-id.js";
import { Clock } from "../../common/time/clock.js";
import type { Transaction } from "../../database/transaction.js";
import { MembersService } from "../members/members.service.js";
import { PlanCatalog } from "../plans/plan-catalog.js";
import { periodKeyFor } from "./usage-period.js";
import { UsageRepository } from "./usage.repository.js";
import { buildWorkspaceView } from "./workspace-view.js";
import { WorkspaceRepository } from "./workspaces.repository.js";
import type { WorkspaceRow } from "./workspaces.repository.js";
import { workspaceResponseSchema } from "./workspaces.schemas.js";
import type {
  UpdateWorkspaceInput,
  WorkspaceLimits,
  WorkspaceResponse,
} from "./workspaces.schemas.js";

// A new workspace starts on the free plan with United States as the default
// destination (contract, Auth and sessions).
export const NEW_WORKSPACE_PLAN = "free";
export const NEW_WORKSPACE_JURISDICTION = "US_HTS";

// The row of a signed-in session exists and both columns have a CHECK, so a
// value outside the lists is a bug, not a client problem (a plain error is a 500).
function toPlanId(value: string): PlanId {
  const planId = PLAN_IDS.find((candidate) => candidate === value);
  if (planId === undefined) {
    throw new Error("Unknown plan in the database");
  }
  return planId;
}

function toJurisdiction(value: string): Jurisdiction {
  const jurisdiction = JURISDICTIONS.find((candidate) => candidate === value);
  if (jurisdiction === undefined) {
    throw new Error("Unknown destination in the database");
  }
  return jurisdiction;
}

export interface WorkspacePlanLimits {
  readonly plan: PlanId;
  readonly limits: WorkspaceLimits;
}

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly repository: WorkspaceRepository,
    private readonly usage: UsageRepository,
    private readonly members: MembersService,
    private readonly plans: PlanCatalog,
    private readonly clock: Clock,
  ) {}

  // The name is already final. The transaction is only passed on.
  async createFree(
    workspaceId: WorkspaceId,
    name: string,
    now: Date,
    tx: Transaction,
  ): Promise<void> {
    await this.repository.insert(
      workspaceId,
      {
        name,
        defaultJurisdiction: NEW_WORKSPACE_JURISDICTION,
        plan: NEW_WORKSPACE_PLAN,
        createdAt: now,
      },
      tx,
    );
  }

  // GET /workspace. Read only: no lock and no transaction. The id comes from the
  // session. The plan decides which usage row counts: a lifetime plan reads the
  // "lifetime" row, a monthly plan reads the row of the current UTC month at the
  // time of the request (docs/decisions.md, 2026-12-04). The rows of the other
  // period are never mixed in. Seats have one definition, MembersService.countSeats.
  async get(workspaceId: WorkspaceId): Promise<WorkspaceResponse> {
    const now = this.clock.now();
    const row = await this.repository.findById(workspaceId);
    if (row === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    return this.toView(workspaceId, row, now);
  }

  // PATCH /workspace. An empty body is a no-op that writes nothing, so updated_at
  // stays and the answer is the same as GET. Otherwise one plain UPDATE of name,
  // default_jurisdiction and updated_at with RETURNING, no transaction and no
  // FOR UPDATE: an update of non-key columns takes FOR NO KEY UPDATE on the row,
  // which queues with an invite and with the last-admin trigger but does not
  // block the KEY SHARE that accept-invite takes (docs/architecture.md, section
  // 4, rule 2). The plan and the id are never in the statement. The id comes
  // from the session.
  async update(workspaceId: WorkspaceId, input: UpdateWorkspaceInput): Promise<WorkspaceResponse> {
    const now = this.clock.now();
    const hasChange = input.name !== undefined || input.defaultJurisdiction !== undefined;
    const row = hasChange
      ? await this.repository.update(workspaceId, input, now)
      : await this.repository.findById(workspaceId);
    if (row === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    return this.toView(workspaceId, row, now);
  }

  // The plan of the workspace and its limits, for modules above this one (review
  // rules now, classifications and batches later). A plain read of the row of the
  // session's own workspace. A missing row is a 404 like everywhere else.
  async getPlanLimits(workspaceId: WorkspaceId): Promise<WorkspacePlanLimits> {
    const row = await this.repository.findById(workspaceId);
    if (row === undefined) {
      throw new AppError(404, "not_found", "Resource not found");
    }
    const plan = toPlanId(row.plan);
    return { plan, limits: this.plans.get(plan).limits };
  }

  // The same body for GET and PATCH. The plan decides which usage row counts.
  private async toView(
    workspaceId: WorkspaceId,
    row: WorkspaceRow,
    now: Date,
  ): Promise<WorkspaceResponse> {
    const plan = toPlanId(row.plan);
    const limits = this.plans.get(plan).limits;
    const counts = await this.usage.read(
      workspaceId,
      periodKeyFor(limits.classifications.period, now),
    );
    const seatsUsed = await this.members.countSeats(workspaceId, now);

    return workspaceResponseSchema.parse(
      buildWorkspaceView({
        workspace: {
          id: row.id,
          name: row.name,
          defaultJurisdiction: toJurisdiction(row.defaultJurisdiction),
          plan,
        },
        limits,
        counts,
        seatsUsed,
        now,
      }),
    );
  }
}
