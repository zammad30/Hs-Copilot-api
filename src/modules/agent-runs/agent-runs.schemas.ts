import { z } from "zod";
import { AGENT_STEP_STATES } from "../../common/classification/classification-constants.js";

// The AgentRun of the contract (Types). Strict, so an extra field fails. `question`
// and `error` are absent unless set: Phase 5 has completed runs only, and the
// stub never asks and never fails.
export const agentRunResponseSchema = z.strictObject({
  id: z.string(),
  classificationId: z.string(),
  steps: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      detail: z.string(),
      state: z.enum(AGENT_STEP_STATES),
    }),
  ),
  question: z
    .strictObject({
      text: z.string(),
      options: z.array(z.strictObject({ label: z.string(), hint: z.string() })),
    })
    .optional(),
  error: z
    .strictObject({
      code: z.enum(["ai_service_unavailable", "ai_service_timeout", "internal_error"]),
      message: z.string(),
    })
    .optional(),
});

export type AgentRunResponse = z.infer<typeof agentRunResponseSchema>;
