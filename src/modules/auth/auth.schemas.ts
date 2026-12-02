import { z } from "zod";
import { emailSchema } from "../../common/pipes/email-schema.js";
import { strictObject } from "../../common/pipes/strict-object.js";

export const resetSchema = strictObject({ email: emailSchema });

export type ResetInput = z.infer<typeof resetSchema>;

export const resetResponseSchema = z.object({ ok: z.literal(true) });

export type ResetResponse = z.infer<typeof resetResponseSchema>;
