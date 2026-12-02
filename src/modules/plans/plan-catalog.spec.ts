import { PLAN_IDS } from "../../common/plans/plan-id.js";
import { CONTRACT_PLANS } from "../../../test/support/contract-plans.js";
import { PlanCatalog } from "./plan-catalog.js";

describe("PlanCatalog", () => {
  const catalog = new PlanCatalog();

  it("lists free, solo and team in that order", () => {
    expect(catalog.list().map((plan) => plan.id)).toEqual(["free", "solo", "team"]);
    expect(catalog.list().map((plan) => plan.id)).toEqual([...PLAN_IDS]);
  });

  it("matches the contract sample catalog", () => {
    expect(catalog.list()).toEqual(CONTRACT_PLANS);
  });

  it.each(PLAN_IDS)("gets the plan %s by id", (id) => {
    expect(catalog.get(id).id).toBe(id);
  });

  it("marks every plan as sample data", () => {
    expect(catalog.list().every((plan) => plan.isSample)).toBe(true);
  });

  it("returns copies, so a caller cannot change the catalog", () => {
    const first = catalog.list();
    const firstPlan = first[0];
    if (firstPlan === undefined) {
      throw new Error("catalog is empty");
    }
    firstPlan.name = "Changed";
    firstPlan.limits.seats = 99;
    first.pop();
    catalog.get("free").limits.classifications.limit = 1;

    expect(catalog.list()).toEqual(CONTRACT_PLANS);
    expect(catalog.get("free")).toEqual(CONTRACT_PLANS[0]);
  });
});
