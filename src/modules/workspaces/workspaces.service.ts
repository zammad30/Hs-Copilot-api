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
import { workspaceResponseSchema } from "./workspaces.schemas.js";
import type { WorkspaceResponse } from "./workspaces.schemas.js";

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
