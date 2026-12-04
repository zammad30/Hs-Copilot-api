// The one list of plan ids. The plan catalog and the CHECK on workspaces.plan
// both use it, and test/plans-schema.e2e-spec.ts compares it with the real
// constraint in the migrated database.
export const PLAN_IDS = ["free", "solo", "team"] as const;

export type PlanId = (typeof PLAN_IDS)[number];

// The plan id for a text value from the database, or undefined when it is not
// one of the closed list.
export function findPlanId(value: string): PlanId | undefined {
  return PLAN_IDS.find((candidate) => candidate === value);
}

// For a row whose plan column has a CHECK: a value outside the list is a bug, not a
// client problem, so it is a plain error (a 500).
export function requirePlanId(value: string | undefined): PlanId {
  const planId = value === undefined ? undefined : findPlanId(value);
  if (planId === undefined) {
    throw new Error("Unknown workspace or plan in the database");
  }
  return planId;
}
