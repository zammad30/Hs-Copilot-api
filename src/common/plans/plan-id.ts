// The one list of plan ids. The plan catalog and the CHECK on workspaces.plan
// both use it, and test/plans-schema.e2e-spec.ts compares it with the real
// constraint in the migrated database.
export const PLAN_IDS = ["free", "solo", "team"] as const;

export type PlanId = (typeof PLAN_IDS)[number];
