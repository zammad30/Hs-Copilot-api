import { z } from "zod";
import { PLAN_IDS } from "../../common/plans/plan-id.js";

// The Plan shape of docs/api-contract.md. Strict, so an extra field fails.
export const planLimitsSchema = z.strictObject({
  classifications: z.strictObject({
    limit: z.number().int().nonnegative(),
    period: z.enum(["lifetime", "month"]),
  }),
  seats: z.number().int().positive(),
  // 0 and 0 means no batch access.
  batch: z.strictObject({
    uploadsPerMonth: z.number().int().nonnegative(),
    maxRows: z.number().int().nonnegative(),
  }),
  secondApprover: z.boolean(),
  auditRetentionDays: z.number().int().positive(),
});

export const planSchema = z.strictObject({
  id: z.enum(PLAN_IDS),
  name: z.string().min(1),
  priceMonthlyCents: z.number().int().nonnegative(),
  limits: planLimitsSchema,
  isSample: z.boolean(),
});

export const plansResponseSchema = z.strictObject({ items: z.array(planSchema) });

export type Plan = z.infer<typeof planSchema>;
export type PlansResponse = z.infer<typeof plansResponseSchema>;
