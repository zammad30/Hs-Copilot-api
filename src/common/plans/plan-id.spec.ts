import { PLAN_IDS, findPlanId, requirePlanId } from "./plan-id.js";

describe("plan id helpers", () => {
  it.each(PLAN_IDS)("finds and requires the plan %s", (id) => {
    expect(findPlanId(id)).toBe(id);
    expect(requirePlanId(id)).toBe(id);
  });

  it.each(["", "TEAM", "enterprise", " free"])("does not find %j", (value) => {
    expect(findPlanId(value)).toBeUndefined();
    expect(() => requirePlanId(value)).toThrow("Unknown workspace or plan in the database");
  });

  it("refuses a missing value, like a workspace row that is not there", () => {
    expect(() => requirePlanId(undefined)).toThrow("Unknown workspace or plan in the database");
  });
});
