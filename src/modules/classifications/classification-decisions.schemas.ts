import { z } from "zod";
import {
  DECISION_CODE_INPUT_MAX,
  DECISION_NOTE_MAX,
  DECISION_REASON_MAX,
} from "../../common/classification/classification-constants.js";
import { strictObject } from "../../common/pipes/strict-object.js";
import { textSchema } from "../../common/pipes/text-schema.js";

const NUL = "\0";

// Optional free text that is blank after trimming counts as absent, like the
// attributes of POST /classifications. A reason that the workspace requires is
// checked by the service, because it depends on the review rules.
function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .refine((value) => !value.includes(NUL), { error: "Invalid character" })
    .transform((value) => (value === "" ? undefined : value))
    .optional();
}

const codeSchema = textSchema({ max: DECISION_CODE_INPUT_MAX });

// Body of POST /classifications/:id/decision (contract, Decision rules): one strict
// object per action, so a field of another action is 422 "Unknown field". What
// depends on the stored record (the code length of the destination, the reason
// rule, the assignee) is checked by the service after the record is found.
export const decisionSchema = z.discriminatedUnion("action", [
  strictObject({ action: z.literal("approve"), code: codeSchema.optional() }),
  strictObject({ action: z.literal("reject"), reason: textSchema({ max: DECISION_REASON_MAX }) }),
  strictObject({
    action: z.literal("override"),
    code: codeSchema,
    reason: optionalText(DECISION_REASON_MAX),
  }),
  strictObject({
    action: z.literal("request_info"),
    assigneeId: textSchema({ max: 100 }),
    note: optionalText(DECISION_NOTE_MAX),
  }),
  strictObject({ action: z.literal("undo") }),
]);

export type DecisionInput = z.infer<typeof decisionSchema>;
