import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import { DEFAULT_REVIEW_RULES, ReviewRulesService } from "./review-rules.service.js";
import type { ReviewRulesRepository } from "./review-rules.repository.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");

describe("DEFAULT_REVIEW_RULES", () => {
  it("has the defaults of the contract", () => {
    expect(DEFAULT_REVIEW_RULES).toEqual({
      highlightAbove: 90,
      requireReviewBelow: 80,
      requireClarifyingQuestion: true,
      requireOverrideReason: true,
      secondApproverChapters: [],
    });
  });

  it("is frozen, so no caller can change the defaults of every later workspace", () => {
    expect(Object.isFrozen(DEFAULT_REVIEW_RULES)).toBe(true);
    expect(Object.isFrozen(DEFAULT_REVIEW_RULES.secondApproverChapters)).toBe(true);
  });
});

describe("ReviewRulesService", () => {
  it("creates the default rules for the workspace with the given time", async () => {
    const insert = vi.fn().mockResolvedValue(undefined);
    const service = new ReviewRulesService({ insert } as unknown as ReviewRulesRepository);
    const tx = openTransaction({} as Database);

    await service.createDefaults(WORKSPACE_ID, NOW, tx);

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW, tx);
  });

  it("lets a repository failure through unchanged", async () => {
    const failure = new Error("insert failed");
    const service = new ReviewRulesService({
      insert: vi.fn().mockRejectedValue(failure),
    } as unknown as ReviewRulesRepository);

    await expect(
      service.createDefaults(WORKSPACE_ID, NOW, openTransaction({} as Database)),
    ).rejects.toBe(failure);
  });
});
