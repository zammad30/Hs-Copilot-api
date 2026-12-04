import type { Jurisdiction } from "../../common/jurisdictions/jurisdiction.js";
import type { PlanId } from "../../common/plans/plan-id.js";
import { periodEndFor } from "./usage-period.js";
import type { UsageCounts } from "./usage.repository.js";
import type { WorkspaceLimits, WorkspaceResponse } from "./workspaces.schemas.js";

export interface WorkspaceViewInput {
  readonly workspace: {
    readonly id: string;
    readonly name: string;
    readonly defaultJurisdiction: Jurisdiction;
    readonly plan: PlanId;
  };
  // The limits of that plan, from the plan catalog.
  readonly limits: WorkspaceLimits;
  // The counts of the period that matches the plan (the caller picked the row).
  readonly counts: UsageCounts;
  readonly seatsUsed: number;
  readonly now: Date;
}

// The Workspace body of the contract. Pure: the period of the plan decides
// whether there is a periodEnd (monthly plans only, the first instant of the
// next UTC month), so a lifetime plan has none.
export function buildWorkspaceView(input: WorkspaceViewInput): WorkspaceResponse {
  const periodEnd = periodEndFor(input.limits.classifications.period, input.now);
  return {
    id: input.workspace.id,
    name: input.workspace.name,
    defaultJurisdiction: input.workspace.defaultJurisdiction,
    plan: input.workspace.plan,
    limits: input.limits,
    usage: {
      classificationsUsed: input.counts.classificationsUsed,
      batchUploadsUsed: input.counts.batchUploadsUsed,
      seatsUsed: input.seatsUsed,
      ...(periodEnd === undefined ? {} : { periodEnd: periodEnd.toISOString() }),
    },
  };
}
