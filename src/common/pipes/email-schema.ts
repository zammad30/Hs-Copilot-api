import { z } from "zod";

// An email as the contract wants it for sign-in, sign-up and reset: trimmed and
// lowercased first, then a valid format of at most 254 characters. The stored
// email is always the lowercase form, so this is also how a lookup key is made.
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
