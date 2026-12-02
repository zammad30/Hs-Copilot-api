import { Injectable } from "@nestjs/common";
import { PLAN_IDS } from "../../common/plans/plan-id.js";
import type { PlanId } from "../../common/plans/plan-id.js";
import type { Plan } from "./plans.schemas.js";

// Sample catalog (docs/api-contract.md, Plans). Constants in code, one source.
// The response order is the order of PLAN_IDS: free, solo, team.
const CATALOG: Readonly<Record<PlanId, Plan>> = {
  free: {
    id: "free",
    name: "Free",
    priceMonthlyCents: 0,
    limits: {
      classifications: { limit: 5, period: "lifetime" },
      seats: 1,
      batch: { uploadsPerMonth: 0, maxRows: 0 },
      secondApprover: false,
      auditRetentionDays: 30,
    },
    isSample: true,
  },
  solo: {
    id: "solo",
    name: "Solo",
    priceMonthlyCents: 1499,
    limits: {
      classifications: { limit: 500, period: "month" },
      seats: 1,
      batch: { uploadsPerMonth: 3, maxRows: 50 },
      secondApprover: false,
      auditRetentionDays: 365,
    },
    isSample: true,
  },
  team: {
    id: "team",
    name: "Team",
    priceMonthlyCents: 2999,
    limits: {
      classifications: { limit: 1300, period: "month" },
      seats: 5,
      batch: { uploadsPerMonth: 10, maxRows: 500 },
      secondApprover: true,
      auditRetentionDays: 730,
    },
    isSample: true,
  },
};

// Every call returns a fresh copy, so a caller cannot change the catalog.
function copyOf(plan: Plan): Plan {
  return structuredClone(plan);
}

@Injectable()
export class PlanCatalog {
  list(): Plan[] {
    return PLAN_IDS.map((id) => copyOf(CATALOG[id]));
  }

  get(id: PlanId): Plan {
    return copyOf(CATALOG[id]);
  }
}
