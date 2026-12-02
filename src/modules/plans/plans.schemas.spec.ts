import { CONTRACT_PLANS } from "../../../test/support/contract-plans.js";
import { planSchema, plansResponseSchema } from "./plans.schemas.js";

describe("plans schemas", () => {
  it("accepts the contract sample catalog", () => {
    expect(plansResponseSchema.parse({ items: CONTRACT_PLANS }).items).toEqual(CONTRACT_PLANS);
  });

  it("rejects an extra field on the response, a plan and the limits", () => {
    const plan = CONTRACT_PLANS[0];
    expect(plansResponseSchema.safeParse({ items: [], extra: 1 }).success).toBe(false);
    expect(planSchema.safeParse({ ...plan, extra: 1 }).success).toBe(false);
    expect(planSchema.safeParse({ ...plan, limits: { ...plan.limits, extra: 1 } }).success).toBe(
      false,
    );
  });

  it("rejects an unknown plan id and a non-integer price", () => {
    const plan = CONTRACT_PLANS[1];
    expect(planSchema.safeParse({ ...plan, id: "enterprise" }).success).toBe(false);
    expect(planSchema.safeParse({ ...plan, priceMonthlyCents: 14.99 }).success).toBe(false);
  });
});
