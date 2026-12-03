import { z } from "zod";

const NUL = "\0";

// Free text that is stored in a Postgres text column: trimmed, 1 to `max`
// characters, and no NUL character. Postgres cannot store U+0000, so without
// this check a NUL passes zod and fails at the insert as a 500. Every text field
// that reaches the database uses this helper, so the rule cannot drift.
export function textSchema(options: { max: number }) {
  return z
    .string()
    .trim()
    .min(1)
    .max(options.max)
    .refine((value) => !value.includes(NUL), { error: "Invalid character" });
}

// A person's name (sign-up, accept-invite, PATCH /me): 1 to 100 characters
// after trimming (contract, Auth and sessions).
export const personNameSchema = textSchema({ max: 100 });
