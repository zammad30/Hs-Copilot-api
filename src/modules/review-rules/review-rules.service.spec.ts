import { AppError, PlanLimitReachedError } from "../../common/errors/app-error.js";
import { parseWorkspaceId } from "../../common/ids/workspace-id.js";
import type { Clock } from "../../common/time/clock.js";
import { openTransaction } from "../../database/transaction.js";
import type { Database } from "../../database/database.tokens.js";
import type { WorkspacesService } from "../workspaces/workspaces.service.js";
import { DEFAULT_REVIEW_RULES, ReviewRulesService } from "./review-rules.service.js";
import type { ReviewRulesRepository, ReviewRulesValues } from "./review-rules.repository.js";
import { updateReviewRulesSchema } from "./review-rules.schemas.js";

const WORKSPACE_ID = parseWorkspaceId("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22");
const NOW = new Date("2026-03-01T12:00:00.000Z");

const STORED: ReviewRulesValues = {
  highlightAbove: 95.5,
  requireReviewBelow: 70,
  requireClarifyingQuestion: false,
  requireOverrideReason: true,
  secondApproverChapters: ["85", "61"],
};

function harness(setup: { secondApprover?: boolean; stored?: ReviewRulesValues | undefined } = {}) {
  const repository = {
    insert: vi.fn().mockResolvedValue(undefined),
    find: vi.fn().mockResolvedValue("stored" in setup ? setup.stored : STORED),
    replace: vi.fn().mockResolvedValue("stored" in setup ? setup.stored : STORED),
  };
  const workspaces = {
    getPlanLimits: vi.fn().mockResolvedValue({
      plan: "team",
      limits: { secondApprover: setup.secondApprover ?? true },
    }),
  };
  const service = new ReviewRulesService(
    repository as unknown as ReviewRulesRepository,
    workspaces as unknown as WorkspacesService,
    { now: () => NOW } as unknown as Clock,
  );
  return { service, repository, workspaces };
}

async function errorOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    return error;
  }
  return undefined;
}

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
    const h = harness();
    const tx = openTransaction({} as Database);

    await h.service.createDefaults(WORKSPACE_ID, NOW, tx);

    expect(h.repository.insert).toHaveBeenCalledTimes(1);
    expect(h.repository.insert).toHaveBeenCalledWith(WORKSPACE_ID, DEFAULT_REVIEW_RULES, NOW, tx);
  });

  it("lets a repository failure through unchanged", async () => {
    const h = harness();
    const failure = new Error("insert failed");
    h.repository.insert.mockRejectedValue(failure);

    await expect(
      h.service.createDefaults(WORKSPACE_ID, NOW, openTransaction({} as Database)),
    ).rejects.toBe(failure);
  });

  describe("get", () => {
    it("returns the rules of the workspace", async () => {
      const h = harness();
      expect(await h.service.get(WORKSPACE_ID)).toEqual(STORED);
      expect(h.repository.find).toHaveBeenCalledWith(WORKSPACE_ID);
    });

    it("answers not_found when the workspace has no row", async () => {
      const error = await errorOf(harness({ stored: undefined }).service.get(WORKSPACE_ID));
      expect(error).toMatchObject({ status: 404, code: "not_found" });
    });
  });

  describe("replace", () => {
    const INPUT = { ...STORED, secondApproverChapters: ["85"] };

    it("writes every field with the clock time and returns what was stored", async () => {
      const h = harness({ stored: { ...STORED, secondApproverChapters: ["85"] } });
      const result = await h.service.replace(WORKSPACE_ID, INPUT);
      expect(h.repository.replace).toHaveBeenCalledWith(WORKSPACE_ID, INPUT, NOW);
      expect(result.secondApproverChapters).toEqual(["85"]);
    });

    it("refuses chapters on a plan without the second approver: reason feature, 0 and 0", async () => {
      const h = harness({ secondApprover: false });
      const error = await errorOf(h.service.replace(WORKSPACE_ID, INPUT));
      expect(error).toBeInstanceOf(PlanLimitReachedError);
      expect(error).toMatchObject({
        status: 403,
        code: "plan_limit_reached",
        details: { reason: "feature", limit: 0, used: 0 },
      });
      expect(h.repository.replace).not.toHaveBeenCalled();
    });

    it("allows an empty chapter list on any plan and does not even read the plan", async () => {
      const h = harness({ secondApprover: false });
      await h.service.replace(WORKSPACE_ID, { ...INPUT, secondApproverChapters: [] });
      expect(h.workspaces.getPlanLimits).not.toHaveBeenCalled();
      expect(h.repository.replace).toHaveBeenCalledTimes(1);
    });

    it("answers not_found when the row is gone", async () => {
      const error = await errorOf(
        harness({ stored: undefined }).service.replace(WORKSPACE_ID, {
          ...INPUT,
          secondApproverChapters: [],
        }),
      );
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ status: 404 });
    });
  });
});

describe("updateReviewRulesSchema", () => {
  const VALID = {
    highlightAbove: 90,
    requireReviewBelow: 80,
    requireClarifyingQuestion: true,
    requireOverrideReason: false,
    secondApproverChapters: ["01", "97"],
  };

  function issuesOf(value: unknown): { path: string; message: string }[] {
    const result = updateReviewRulesSchema.safeParse(value);
    return result.success
      ? []
      : result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        }));
  }

  it("accepts a full body, with decimals and the edges of both ranges", () => {
    expect(updateReviewRulesSchema.safeParse(VALID).success).toBe(true);
    expect(
      updateReviewRulesSchema.safeParse({ ...VALID, highlightAbove: 100, requireReviewBelow: 0 })
        .success,
    ).toBe(true);
    expect(
      updateReviewRulesSchema.safeParse({
        ...VALID,
        highlightAbove: 33.333,
        requireReviewBelow: 33.333,
      }).success,
    ).toBe(true);
  });

  it.each([
    ["a missing field", { ...VALID, requireOverrideReason: undefined }, "requireOverrideReason"],
    ["a threshold above 100", { ...VALID, highlightAbove: 100.1 }, "highlightAbove"],
    ["a negative threshold", { ...VALID, requireReviewBelow: -1 }, "requireReviewBelow"],
    ["a threshold that is text", { ...VALID, highlightAbove: "90" }, "highlightAbove"],
    [
      "a flag that is text",
      { ...VALID, requireClarifyingQuestion: "yes" },
      "requireClarifyingQuestion",
    ],
    ["chapter 00", { ...VALID, secondApproverChapters: ["00"] }, "secondApproverChapters.0"],
    ["chapter 98", { ...VALID, secondApproverChapters: ["98"] }, "secondApproverChapters.0"],
    ["chapter 1", { ...VALID, secondApproverChapters: ["1"] }, "secondApproverChapters.0"],
    [
      "chapters that are not text",
      { ...VALID, secondApproverChapters: [85] },
      "secondApproverChapters.0",
    ],
    [
      "chapters that are not an array",
      { ...VALID, secondApproverChapters: "85" },
      "secondApproverChapters",
    ],
    ["an unknown field", { ...VALID, plan: "team" }, "plan"],
  ])("refuses %s", (_name, value, path) => {
    expect(issuesOf(value).some((issue) => issue.path === path)).toBe(true);
  });

  it("refuses requireReviewBelow above highlightAbove at requireReviewBelow", () => {
    expect(issuesOf({ ...VALID, highlightAbove: 70, requireReviewBelow: 70.5 })).toEqual([
      { path: "requireReviewBelow", message: "Must not be above highlightAbove" },
    ]);
  });

  it("refuses a duplicate chapter at secondApproverChapters", () => {
    expect(issuesOf({ ...VALID, secondApproverChapters: ["85", "85"] })).toEqual([
      { path: "secondApproverChapters", message: "Chapters must be unique" },
    ]);
  });
});
