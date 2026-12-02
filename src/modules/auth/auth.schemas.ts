import { z } from "zod";
import { ROLES } from "../../common/decorators/roles.decorator.js";
import { emailSchema } from "../../common/pipes/email-schema.js";
import { strictObject } from "../../common/pipes/strict-object.js";

// The password is counted exactly as sent: no trimming, no composition rules.
export const signInSchema = strictObject({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

export type SignInInput = z.infer<typeof signInSchema>;

// The Session of the contract. The real API always sends all six fields.
export const sessionSchema = z.object({
  userId: z.string(),
  email: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  workspaceName: z.string(),
  role: z.enum(ROLES),
});

export type SessionResponse = z.infer<typeof sessionSchema>;

export const authResponseSchema = z.object({ session: sessionSchema });

export type AuthResponse = z.infer<typeof authResponseSchema>;

export const resetSchema = strictObject({ email: emailSchema });

export type ResetInput = z.infer<typeof resetSchema>;

export const resetResponseSchema = z.object({ ok: z.literal(true) });

export type ResetResponse = z.infer<typeof resetResponseSchema>;
