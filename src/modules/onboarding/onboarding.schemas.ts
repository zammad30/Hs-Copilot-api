import { z } from "zod";
import { emailSchema } from "../../common/pipes/email-schema.js";
import { strictObject } from "../../common/pipes/strict-object.js";

// Name: 1 to 100 characters after trimming. A NUL character is refused here
// because Postgres cannot store it (it would be a 500 at the insert). The
// password is counted exactly as sent: no trimming, no composition rules.
// Shared by sign-up and accept-invite, so the two cannot drift apart.
export const personNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !value.includes("\0"), { error: "Invalid character" });

export const newPasswordSchema = z.string().min(8).max(128);

export const signUpSchema = strictObject({
  name: personNameSchema,
  email: emailSchema,
  password: newPasswordSchema,
});

export type SignUpInput = z.infer<typeof signUpSchema>;

// The token is the credential and is used exactly as sent: no trim and no format
// check, so a wrong token is a 400 invalid_invite and never a 422. The maximum
// only bounds absurd input (a real token has 43 characters). The email and the
// role come from the invite, never from the request.
export const acceptInviteSchema = strictObject({
  token: z.string().min(1).max(256),
  name: personNameSchema,
  password: newPasswordSchema,
});

export type AcceptInviteInput = z.infer<typeof acceptInviteSchema>;
