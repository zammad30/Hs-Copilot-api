import { z } from "zod";
import { emailSchema } from "../../common/pipes/email-schema.js";
import { strictObject } from "../../common/pipes/strict-object.js";

// Name: 1 to 100 characters after trimming. A NUL character is refused here
// because Postgres cannot store it (it would be a 500 at the insert). The
// password is counted exactly as sent: no trimming, no composition rules.
export const signUpSchema = strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((value) => !value.includes("\0"), { error: "Invalid character" }),
  email: emailSchema,
  password: z.string().min(8).max(128),
});

export type SignUpInput = z.infer<typeof signUpSchema>;
