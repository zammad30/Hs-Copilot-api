import { z } from "zod";
import { strictObject } from "../../common/pipes/strict-object.js";

// Chapters "01" to "97" (contract, Review rules).
const CHAPTER = /^(0[1-9]|[1-8][0-9]|9[0-7])$/;

const threshold = z.number().min(0).max(100);

// Body of PUT /review-rules: every field is required and the whole row is
// replaced. The two cross-field rules are checked here because they need no
// stored data: requireReviewBelow must not be above highlightAbove, and the
// chapters must be unique (a CHECK cannot compare array elements).
export const updateReviewRulesSchema = strictObject({
  highlightAbove: threshold,
  requireReviewBelow: threshold,
  requireClarifyingQuestion: z.boolean(),
  requireOverrideReason: z.boolean(),
  secondApproverChapters: z.array(
    z.string().regex(CHAPTER, { error: "Must be a chapter 01 to 97" }),
  ),
}).superRefine((value, context) => {
  if (
    typeof value.highlightAbove === "number" &&
    typeof value.requireReviewBelow === "number" &&
    value.requireReviewBelow > value.highlightAbove
  ) {
    context.addIssue({
      code: "custom",
      path: ["requireReviewBelow"],
      message: "Must not be above highlightAbove",
    });
  }
  if (
    Array.isArray(value.secondApproverChapters) &&
    new Set(value.secondApproverChapters).size !== value.secondApproverChapters.length
  ) {
    context.addIssue({
      code: "custom",
      path: ["secondApproverChapters"],
      message: "Chapters must be unique",
    });
  }
});

export type UpdateReviewRulesInput = z.infer<typeof updateReviewRulesSchema>;

// The ReviewRules of the contract.
export const reviewRulesResponseSchema = z.strictObject({
  highlightAbove: z.number(),
  requireReviewBelow: z.number(),
  requireClarifyingQuestion: z.boolean(),
  requireOverrideReason: z.boolean(),
  secondApproverChapters: z.array(z.string()),
});

export type ReviewRulesResponse = z.infer<typeof reviewRulesResponseSchema>;
