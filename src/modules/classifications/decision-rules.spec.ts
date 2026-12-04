import type { PathLevel } from "../../common/classification/classification-constants.js";
import { applyDecision } from "./decision-rules.js";
import type { DecisionState, ValidatedDecision } from "./decision-rules.js";

const SUGGESTED = "8518300000";
const OTHER = "8517130000";

function pathFor(digits: string): PathLevel[] {
  return [{ level: "national", code: `path-of-${digits}`, title: "t", isSample: true }];
}

const NEEDS_REVIEW: DecisionState = {
  status: "needs_review",
  finalCode: null,
  overridden: false,
  path: pathFor(SUGGESTED),
};
const APPROVED: DecisionState = {
  status: "approved",
  finalCode: SUGGESTED,
  overridden: false,
  path: pathFor(SUGGESTED),
};

function apply(
  decision: ValidatedDecision,
  current: DecisionState = NEEDS_REVIEW,
  snapshot: DecisionState | null = null,
) {
  const result = applyDecision({ current, snapshot, suggestedCode: SUGGESTED, decision, pathFor });
  if (result.kind !== "applied") {
    throw new Error("Expected an applied decision");
  }
  return result.outcome;
}

describe("applyDecision", () => {
  describe("approve", () => {
    it("approves the suggested code when no code is given", () => {
      const outcome = apply({ action: "approve" });
      expect(outcome.next).toEqual({
        status: "approved",
        finalCode: SUGGESTED,
        overridden: false,
        path: pathFor(SUGGESTED),
      });
      expect(outcome.audit).toEqual({
        action: "approved",
        detail: "Approved the suggested code 8518.30.0000",
      });
    });

    it("approves a given code, not overridden, with the path of that code", () => {
      const outcome = apply({ action: "approve", code: OTHER });
      expect(outcome.next).toMatchObject({
        status: "approved",
        finalCode: OTHER,
        overridden: false,
        path: pathFor(OTHER),
      });
      expect(outcome.audit.detail).toBe("Approved with code 8517.13.0000");
    });

    it("clears the overridden flag of an earlier override", () => {
      const overridden: DecisionState = { ...APPROVED, finalCode: OTHER, overridden: true };
      expect(apply({ action: "approve" }, overridden).next.overridden).toBe(false);
    });
  });

  describe("override", () => {
    it("is approved with the code and overridden, never rejected", () => {
      const outcome = apply({ action: "override", code: OTHER, reason: "Wrong heading" });
      expect(outcome.next).toEqual({
        status: "approved",
        finalCode: OTHER,
        overridden: true,
        path: pathFor(OTHER),
      });
      expect(outcome.audit).toEqual({
        action: "overridden",
        detail: "Overridden with code 8517.13.0000. Reason: Wrong heading",
      });
    });

    it("works without a reason when the rule is off", () => {
      expect(apply({ action: "override", code: OTHER }).audit.detail).toBe(
        "Overridden with code 8517.13.0000",
      );
    });
  });

  describe("reject", () => {
    it("clears the final code and the flag, and the path follows the suggested code", () => {
      const overridden: DecisionState = {
        status: "approved",
        finalCode: OTHER,
        overridden: true,
        path: pathFor(OTHER),
      };
      const outcome = apply({ action: "reject", reason: "Not a match" }, overridden);
      expect(outcome.next).toEqual({
        status: "rejected",
        finalCode: null,
        overridden: false,
        path: pathFor(SUGGESTED),
      });
      expect(outcome.audit).toEqual({
        action: "rejected",
        detail: "Rejected. Reason: Not a match",
      });
    });
  });

  describe("request_info", () => {
    it("only sets pending and keeps the rest", () => {
      const outcome = apply({ action: "request_info", assigneeName: "Mina" }, APPROVED);
      expect(outcome.next).toEqual({ ...APPROVED, status: "pending" });
      expect(outcome.audit).toEqual({
        action: "info_requested",
        detail: "Information requested from Mina",
      });
    });

    it("adds the note to the audit detail", () => {
      expect(
        apply({ action: "request_info", assigneeName: "Mina", note: "Send the datasheet" }).audit
          .detail,
      ).toBe("Information requested from Mina. Note: Send the datasheet");
    });
  });

  describe("snapshot and undo", () => {
    it.each<[string, ValidatedDecision]>([
      ["approve", { action: "approve" }],
      ["override", { action: "override", code: OTHER }],
      ["reject", { action: "reject", reason: "no" }],
      ["request_info", { action: "request_info", assigneeName: "Mina" }],
    ])("%s saves the state before it as the snapshot", (_name, decision) => {
      const old: DecisionState = { ...APPROVED, finalCode: OTHER };
      expect(apply(decision, old, null).snapshot).toEqual(old);
    });

    it("replaces an older snapshot: only one step of history is kept", () => {
      const first = apply({ action: "approve" }, NEEDS_REVIEW);
      const second = apply({ action: "reject", reason: "no" }, first.next, first.snapshot);
      expect(second.snapshot).toEqual(first.next);
    });

    it("undo restores the snapshot and clears it, with one audit entry", () => {
      const first = apply({ action: "override", code: OTHER });
      const result = applyDecision({
        current: first.next,
        snapshot: first.snapshot,
        suggestedCode: SUGGESTED,
        decision: { action: "undo" },
        pathFor,
      });
      expect(result).toEqual({
        kind: "applied",
        outcome: {
          next: NEEDS_REVIEW,
          snapshot: null,
          audit: { action: "undone", detail: "Undid the last decision" },
        },
      });
    });

    it("a second undo in a row has nothing to undo", () => {
      expect(
        applyDecision({
          current: NEEDS_REVIEW,
          snapshot: null,
          suggestedCode: SUGGESTED,
          decision: { action: "undo" },
          pathFor,
        }),
      ).toEqual({ kind: "nothing_to_undo" });
    });
  });

  it("allows any decision from every status", () => {
    for (const status of ["needs_review", "pending", "approved", "rejected"] as const) {
      const current: DecisionState = { ...NEEDS_REVIEW, status };
      for (const decision of [
        { action: "approve" },
        { action: "reject", reason: "r" },
        { action: "override", code: OTHER },
        { action: "request_info", assigneeName: "Mina" },
      ] as const) {
        expect(apply(decision, current).audit.action).toBeDefined();
      }
    }
  });
});
