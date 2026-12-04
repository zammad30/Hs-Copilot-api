import { z } from "zod";
import { JURISDICTIONS } from "../../common/jurisdictions/jurisdiction.js";
import { PLAN_IDS } from "../../common/plans/plan-id.js";
import { strictObject } from "../../common/pipes/strict-object.js";
import { textSchema } from "../../common/pipes/text-schema.js";

// The PlanLimits and PlanUsage of the contract. The limits schema is written out
// here and not imported from the plans module (no deep imports between modules).
// workspaces.schemas.spec.ts parses every catalog plan with it, so the two cannot
// drift apart without a failing test.
export const workspaceLimitsSchema = z.strictObject({
  classifications: z.strictObject({
    limit: z.number().int().nonnegative(),
    period: z.enum(["lifetime", "month"]),
  }),
  seats: z.number().int().positive(),
  batch: z.strictObject({
    uploadsPerMonth: z.number().int().nonnegative(),
    maxRows: z.number().int().nonnegative(),
  }),
  secondApprover: z.boolean(),
  auditRetentionDays: z.number().int().positive(),
});

// periodEnd is present for monthly plans only (contract, PlanUsage).
const workspaceUsageSchema = z.strictObject({
  classificationsUsed: z.number().int().nonnegative(),
  batchUploadsUsed: z.number().int().nonnegative(),
  seatsUsed: z.number().int().nonnegative(),
  periodEnd: z.iso.datetime().optional(),
});

// The Workspace of the contract. Strict, so an extra field fails instead of
// reaching a client.
export const workspaceResponseSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  defaultJurisdiction: z.enum(JURISDICTIONS),
  plan: z.enum(PLAN_IDS),
  limits: workspaceLimitsSchema,
  usage: workspaceUsageSchema,
});

// Body of PATCH /workspace: a partial of name and default destination only. Any
// other key (plan, id, workspaceId) is 422 "Unknown field". {} is allowed and
// changes nothing (contract, Endpoints).
export const updateWorkspaceSchema = strictObject({
  name: textSchema({ max: 80 }).optional(),
  defaultJurisdiction: z.enum(JURISDICTIONS).optional(),
});

export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;

export type WorkspaceResponse = z.infer<typeof workspaceResponseSchema>;
export type WorkspaceLimits = z.infer<typeof workspaceLimitsSchema>;
