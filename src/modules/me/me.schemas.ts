import { z } from "zod";
import { ROLES } from "../../common/decorators/roles.decorator.js";
import { strictObject } from "../../common/pipes/strict-object.js";
import { personNameSchema } from "../../common/pipes/text-schema.js";

// 1 to 100 characters after trimming, no NUL (contract, Auth and sessions).
export const updateMeSchema = strictObject({ name: personNameSchema });

export type UpdateMeInput = z.infer<typeof updateMeSchema>;

export const meResponseSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  // One item for now: there is one workspace per user.
  workspaces: z.array(z.object({ id: z.string(), name: z.string(), role: z.enum(ROLES) })),
});

export type MeResponse = z.infer<typeof meResponseSchema>;

export const updateMeResponseSchema = z.object({ name: z.string() });

export type UpdateMeResponse = z.infer<typeof updateMeResponseSchema>;
